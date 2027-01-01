// The request pipeline every platform shares (ADR 0007). An entry only maps a platform call to it.
import { type App, type Built, internals } from "./app.ts";
import { prefixOf } from "./codec.ts";
import { Context } from "./context.ts";
import type { Credentials } from "./credentials.ts";
import { autoDeferOf, deliver, finishDeferred, raceTimer, REPORT_FAILED, TIMED_OUT } from "./defer.ts";
import { type Interaction, InteractionType, ResponseType } from "./discord.ts";
import { dispatch, NO_CHOICES } from "./dispatch.ts";
import { defaultError, renderError } from "./error-renderer.ts";
import { DiscordApiError } from "./errors.ts";
import { decodeEvent, EventContext } from "./events.ts";
import { type Logger, serializeError, withFields } from "./log.ts";
import { type Answer, dataOf, deferralResponse, type Shown, sourceMessage, toAnswer } from "./response.ts";
import type { RestOptions } from "./rest/client.ts";
import { InteractionClient } from "./rest/interaction.ts";
import type { Transport } from "./transport.ts";
import type { BindingsOf, DataOf, Env, MaybePromise, Platform } from "./types.ts";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from "./verify.ts";

/** Largest accepted request body; larger ones are answered 413. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Longest a Webhook Event waits for the Bot Data before its 204, in ms; Discord allows 3 seconds. */
const EVENT_LOAD_WAIT = 2000;

const decoder = new TextDecoder();

export type HandleOptions<E extends Env> = {
  /** The Credentials, or a loader, called only for a request that carries a signature. */
  credentials: Credentials | (() => MaybePromise<Credentials>);
  env: BindingsOf<E>;
  platform?: Platform | undefined;
  /** Overrides the App's Transport. */
  transport?: Transport | undefined;
  /** When the request arrived (ms since the epoch), for Auto Defer's threshold. Default: now. */
  receivedAt?: number | undefined;
} & (
  | { /** The Bot Data, already built. */ data: DataOf<E>; loadData?: undefined }
  | {
      data?: undefined;
      /** Builds the Bot Data, called once an Interaction is verified; Auto Defer covers a slow one. */
      loadData: () => MaybePromise<DataOf<E>>;
    }
);

/**
 * Answers one HTTP request carrying an Interaction (or, at the events path, a Webhook Event),
 * with the Credentials and Bot Data given, as values or loaders. `app.fetch` passes the App's own
 * loaders; use this for custom routing.
 */
export async function handleInteraction<E extends Env>(app: App<E>, request: Request, options: HandleOptions<E>): Promise<Response> {
  const built = internals(app).build();
  if (new URL(request.url).pathname === built.eventsPath) return handleEvent(app, request, options);
  const signed = await readSigned(built, request, options);
  if (signed instanceof Response) return signed;
  const { body: interaction, credentials } = signed;
  if (!isInteraction(interaction)) return notAnInteraction();
  if (interaction.type === InteractionType.Ping) return Response.json({ type: ResponseType.Pong });

  const log = withFields(built.logger, logFields(interaction));
  const rest = restOptions(built, options, log);
  const client = new InteractionClient(interaction.application_id, interaction.id, interaction.token, rest);
  const answering = answerInteraction(built, interaction, options, credentials, client, rest, log);
  const auto = autoDeferOf(built, interaction, options.receivedAt ?? Date.now());
  const first = auto ? await raceTimer(answering, auto.wait) : await answering;
  const overdue = auto && first === TIMED_OUT ? auto.deferral : undefined;
  if (overdue) log.debug({ msg: "Auto Defer", kind: overdue.kind });
  // The handler may still be running: its answer is then delivered once it has one (ADR 0027).
  const answer: Answer = overdue ? { response: deferralResponse(overdue), files: [] } : (first as Answered<E>).answer;
  const deferral = overdue ?? answer.deferred;
  noteAnswer(client, interaction, answer);

  if (!deferral) return answer.files.length > 0 ? sendThroughCallback(log, answer, client) : Response.json(answer.response);
  const finish = async () => {
    const { answer: ready, c } = await answering;
    if (c) return finishDeferred(built, c, ready, { ...deferral });
    // Loading the Bot Data failed, so there is no Context, and no Error Renderer without one.
    await deliver(client, log, ready, true, { ...deferral }).catch((error: unknown) => log.error({ msg: REPORT_FAILED, error: serializeError(error) }));
  };
  if (options.platform?.waitUntil) {
    options.platform.waitUntil(finish());
    return Response.json(answer.response);
  }
  // No waitUntil (AWS Lambda, an untracked server): answer through the callback endpoint, then
  // finish the work, then answer the HTTP request with 202 (ADR 0007). Work whose loading reply
  // never appeared is not started.
  const sent = await sendThroughCallback(log, answer, client);
  if (sent.status === 202) await finish();
  return sent;
}

/** An Interaction's answer, and the Context it was made with, unless the Bot Data did not load. */
interface Answered<E extends Env> {
  answer: Answer;
  c?: Context<E>;
}

/** Tells the Interaction Client what the original response shows, so later edits fit it. */
function noteAnswer(client: InteractionClient, interaction: Interaction, answer: Answer): void {
  switch (answer.response.type) {
    case ResponseType.DeferredMessageUpdate:
      return client.note(sourceMessage(interaction) ?? {});
    case ResponseType.UpdateMessage: {
      const shown = sourceMessage(interaction);
      const data = dataOf(answer) as Shown;
      return client.note({ ...shown, ...data, flags: (shown?.flags ?? 0) | (data.flags ?? 0) });
    }
    default:
      return client.note(dataOf(answer) as Shown);
  }
}

function restOptions<E extends Env>(built: Built<E>, options: HandleOptions<E>, logger: Logger): RestOptions {
  return { transport: options.transport ?? built.transport, logger, maxRateLimitWait: built.maxRateLimitWait, timeout: built.requestTimeout };
}

/**
 * Verifies and parses a signed request; a Response when it must be rejected. Cheapest checks first,
 * so a request that is not from Discord costs no loader and little memory.
 */
async function readSigned<E extends Env>(built: Built<E>, request: Request, options: HandleOptions<E>): Promise<Response | { body: unknown; credentials: Credentials }> {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
  const signature = request.headers.get(SIGNATURE_HEADER);
  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!signature || !timestamp) return notVerified();
  const body = await readBody(request);
  if (!body) return new Response("Payload Too Large", { status: 413 });
  let credentials: Credentials;
  try {
    credentials = typeof options.credentials === "function" ? await options.credentials() : options.credentials;
  } catch (error) {
    built.logger.error({ msg: "Loading Credentials failed; retrying on the next request", error: serializeError(error) });
    return serverError();
  }
  if (!(await verifySignature(credentials.publicKey, signature, timestamp, body, { maxAge: built.maxSignatureAge }))) return notVerified();
  try {
    return { body: JSON.parse(decoder.decode(body)) as unknown, credentials };
  } catch {
    return notAnInteraction();
  }
}

/** The request's body, read no further than the limit; undefined when it is larger. */
async function readBody(request: Request): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let chunk = await reader?.read(); chunk?.value; chunk = await reader?.read()) {
    size += chunk.value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader?.cancel();
      return undefined;
    }
    chunks.push(chunk.value);
  }
  if (chunks.length === 1) return chunks[0];
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/** The Bot Data, given or loaded; logs a failure. */
async function dataFor<E extends Env>(options: HandleOptions<E>, log: Logger): Promise<DataOf<E>> {
  try {
    return (options.loadData ? await options.loadData() : options.data) as DataOf<E>;
  } catch (error) {
    log.error({ msg: "Loading Bot Data failed; retrying on the next request", error: serializeError(error) });
    throw error;
  }
}

/**
 * Answers a Webhook Event request: 204 at once, the App's Event Handler as Background Work.
 * Without a platform waitUntil the handler runs before the 204, within Discord's 3 seconds.
 */
export async function handleEvent<E extends Env>(app: App<E>, request: Request, options: HandleOptions<E>): Promise<Response> {
  const receivedAt = options.receivedAt ?? Date.now();
  const built = internals(app).build();
  const signed = await readSigned(built, request, options);
  if (signed instanceof Response) return signed;
  const { body, credentials } = signed;
  if (typeof body !== "object" || body === null || typeof (body as { type?: unknown }).type !== "number") return new Response("Not a webhook event", { status: 400 });
  const { type, event } = body as { type: number; event?: unknown };
  const ack = new Response(null, { status: 204 });
  // 0 is Discord's PING; types this version does not know are ACKed and ignored.
  const handler = built.events;
  if (type !== 1 || !handler) return ack;

  const decoded = decodeEvent(event);
  const log = withFields(built.logger, { event: decoded.type });
  const waitUntil = options.platform?.waitUntil?.bind(options.platform);
  const loading = dataFor(options, log);
  try {
    // An event refused with a 500 is sent again, so failing to load does not lose it. A slow loader
    // does not hold up the 204, or Discord would send the event again while this one is handled.
    await (waitUntil ? raceTimer(loading, EVENT_LOAD_WAIT - (Date.now() - receivedAt)) : loading);
  } catch {
    return serverError();
  }
  const work = (async () => {
    try {
      const { env, platform } = options;
      await handler(new EventContext<E>({ env, data: await loading, platform, logger: log, credentials, rest: restOptions(built, options, log) }), decoded);
    } catch (error) {
      // Only logged: the event is already ACKed.
      log.error({ msg: "Event Handler failed", error: serializeError(error) });
    }
  })();
  if (waitUntil) waitUntil(work);
  else await work;
  return ack;
}

/**
 * Answers through the callback endpoint (multipart when there are files), then answers the
 * HTTP request with 202. If Discord rejects it, the Interaction is still unanswered, so the
 * HTTP response carries the generic error instead.
 */
async function sendThroughCallback(log: Logger, answer: Answer, client: InteractionClient): Promise<Response> {
  try {
    await client.callback(answer.response, answer.files);
    return new Response(null, { status: 202 });
  } catch (error) {
    // DiscordApiError names the route template, never the URL: it holds the Interaction token.
    const detail = error instanceof DiscordApiError ? { status: error.status, code: error.code, route: error.route, errors: error.errors } : { error: serializeError(error) };
    log.error({ msg: "Answering through the callback endpoint failed", ...detail });
    return Response.json(defaultError(error, true).response);
  }
}

async function answerInteraction<E extends Env>(
  built: Built<E>,
  interaction: Interaction,
  options: HandleOptions<E>,
  credentials: Credentials,
  client: InteractionClient,
  rest: RestOptions,
  log: Logger,
): Promise<Answered<E>> {
  const isAutocomplete = interaction.type === InteractionType.ApplicationCommandAutocomplete;
  let data: DataOf<E>;
  try {
    data = await dataFor(options, log);
  } catch {
    return { answer: isAutocomplete ? noChoices() : defaultError(undefined, true) };
  }
  const c = new Context<E>({ interaction, env: options.env, data, platform: options.platform, logger: log, credentials, client, rest });
  try {
    const answer = await toAnswer(await dispatch(built, c), interaction, client.route);
    if (!isAutocomplete || answer.response.type === ResponseType.ApplicationCommandAutocompleteResult) return { answer, c };
    // Middleware that stops a Command answers its autocomplete too.
    log.debug({ msg: "Autocomplete answered with something else than Choices; none shown" });
  } catch (error) {
    if (!isAutocomplete) return { answer: await renderError(built, error, c), c };
    log.error({ msg: "Autocomplete failed", error: serializeError(error) });
  }
  // A message is no answer to autocomplete; the user sees no suggestions.
  return { answer: noChoices(), c };
}

const noChoices = (): Answer => ({ response: NO_CHOICES, files: [] });

/**
 * What every entry logged while answering an Interaction carries: its id and type, the Command or
 * the handler (the `custom_id` prefix, never its Custom ID State), guild and user.
 */
function logFields(interaction: Interaction): Record<string, unknown> {
  const { data, member, user, guild_id } = interaction as {
    data?: { name?: unknown; custom_id?: unknown };
    member?: { user?: { id: string } };
    user?: { id: string };
    guild_id?: string;
  };
  const userId = (member?.user ?? user)?.id;
  return {
    interactionId: interaction.id,
    interactionType: interaction.type,
    ...(typeof data?.name === "string" && { command: data.name }),
    ...(typeof data?.custom_id === "string" && { handler: prefixOf(data.custom_id)[0] }),
    ...(guild_id !== undefined && { guildId: guild_id }),
    ...(userId !== undefined && { userId }),
  };
}

function isInteraction(value: unknown): value is Interaction {
  if (typeof value !== "object" || value === null) return false;
  const { type, id } = value as { type?: unknown; id?: unknown };
  return typeof type === "number" && typeof id === "string";
}

const notVerified = () => new Response("Invalid request signature", { status: 401 });
export const serverError = () => new Response("Internal Server Error", { status: 500 });
const notAnInteraction = () => new Response("Not an Interaction", { status: 400 });
