// The request pipeline every platform shares (ADR 0007). An entry only maps a platform call to it.
import { type App, internals } from "./app.ts";
import type { Built } from "./app-tree.ts";
import { prefixOf } from "./codec.ts";
import { Context } from "./context.ts";
import type { Credentials } from "./credentials.ts";
import { type Answered, autoDeferOf, finishDeferred, raceTimer, TIMED_OUT } from "./defer.ts";
import { type Interaction, InteractionType, ResponseType } from "./discord.ts";
import { dispatch, NO_CHOICES } from "./dispatch.ts";
import { defaultError, renderError } from "./error-renderer.ts";
import { decodeEvent, EventContext } from "./events.ts";
import { type Logger, serializeError, withFields } from "./log.ts";
import { type Answer, applied, dataOf, deferralResponse, respond, sourceMessage, toAnswer } from "./response.ts";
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
  const receivedAt = options.receivedAt ?? Date.now();
  const signed = await readSigned(built, request, options);
  if (signed instanceof Response) return signed;
  const { body: interaction, credentials } = signed;
  if (!isInteraction(interaction)) return badRequest();
  if (interaction.type === InteractionType.Ping) return Response.json({ type: ResponseType.Pong });

  const log = withFields(built.logger, logFields(interaction));
  const rest = restOptions(built, options, log);
  const client = new InteractionClient(interaction.application_id, interaction.id, interaction.token, rest);
  const answering = answerInteraction(built, interaction, options, credentials, client, rest, log);
  const auto = autoDeferOf(built, interaction, receivedAt);
  const first = auto ? await raceTimer(answering, auto.wait) : await answering;
  const overdue = auto && first === TIMED_OUT ? auto.deferral : undefined;
  if (overdue) log.debug({ msg: "Auto Defer", kind: overdue.kind });
  // The handler may still be running: its answer is then delivered once it has one (ADR 0027).
  const ready: Answer = overdue ? { response: deferralResponse(overdue), files: [] } : (first as Answered<E>).answer;
  const answer = { ...ready, response: respond(ready.response, built.allowedMentions) };
  const deferral = overdue ?? answer.deferred;
  noteAnswer(client, interaction, answer);

  if (!deferral) return answer.files.length > 0 ? sendThroughCallback(log, answer, client) : Response.json(answer.response);
  const finish = async () => finishDeferred(built, await answering, { ...deferral });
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

/** Tells the Interaction Client what the original response shows, so later edits fit it. */
function noteAnswer(client: InteractionClient, interaction: Interaction, answer: Answer): void {
  const { type } = answer.response;
  const updates = type === ResponseType.DeferredMessageUpdate || type === ResponseType.UpdateMessage;
  client.note(applied(updates ? sourceMessage(interaction) : undefined, dataOf(answer)));
}

function restOptions<E extends Env>(built: Built<E>, options: HandleOptions<E>, logger: Logger): RestOptions {
  return {
    transport: options.transport ?? built.transport,
    logger,
    maxRateLimitWait: built.maxRateLimitWait,
    timeout: built.requestTimeout,
    allowedMentions: built.allowedMentions,
  };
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
  const credentials = await load("Credentials", () => credentialsOf(options), built.logger).catch(serverError);
  if (credentials instanceof Response) return credentials;
  if (!(await verifySignature(credentials.publicKey, signature, timestamp, body, { maxAge: built.maxSignatureAge }))) return notVerified();
  try {
    return { body: JSON.parse(decoder.decode(body)) as unknown, credentials };
  } catch {
    return badRequest();
  }
}

/** The request's body, read no further than the limit; undefined when it is larger. */
async function readBody(request: Request): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return undefined;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  // The DOM types do not know that streams iterate; every server runtime does. Returning cancels the stream.
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array<ArrayBuffer>>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return chunks.length === 1 ? chunks[0] : new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** Runs a loader; a failure is logged and passed on. */
async function load<T>(what: string, loader: () => MaybePromise<T>, log: Logger): Promise<T> {
  try {
    return await loader();
  } catch (error) {
    log.error({ msg: `Loading ${what} failed; retrying on the next request`, error: serializeError(error) });
    throw error;
  }
}

const credentialsOf = <E extends Env>({ credentials }: HandleOptions<E>): MaybePromise<Credentials> => (typeof credentials === "function" ? credentials() : credentials);

/** The Bot Data, given or loaded. */
const dataOfApp = <E extends Env>(options: HandleOptions<E>): MaybePromise<DataOf<E>> => (options.loadData ? options.loadData() : (options.data as DataOf<E>));
const dataFor = <E extends Env>(options: HandleOptions<E>, log: Logger): Promise<DataOf<E>> => load("Bot Data", () => dataOfApp(options), log);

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
  if (!hasType(body)) return badRequest();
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
      await handler(eventContext(built, options, log, credentials, await loading), decoded);
    } catch (error) {
      // Only logged: the event is already ACKed.
      log.error({ msg: "Event Handler failed", error: serializeError(error) });
    }
  })();
  if (waitUntil) waitUntil(work);
  else await work;
  return ack;
}

function eventContext<E extends Env>(built: Built<E>, options: HandleOptions<E>, logger: Logger, credentials: Credentials, data: DataOf<E>): EventContext<E> {
  const { env, platform } = options;
  return new EventContext<E>({ env, data, platform, logger, credentials, rest: restOptions(built, options, logger) });
}

/**
 * Runs `fn` outside any request, with the Credentials and Bot Data given: what `app.run` does with
 * the App's own. Every failure, a loader's too, is logged once and rejects.
 */
export async function runWork<E extends Env, T>(app: App<E>, options: HandleOptions<E>, fn: (c: EventContext<E>) => MaybePromise<T>): Promise<T> {
  const { build, log } = internals(app);
  // No request has to be answered in time, so without a platform to hold Background Work it is waited for.
  const work: Promise<unknown>[] = [];
  const platform = options.platform?.waitUntil ? options.platform : { waitUntil: (promise: Promise<unknown>) => void work.push(promise) };
  try {
    return await fn(eventContext(build(), { ...options, platform }, log(), await credentialsOf(options), await dataOfApp(options)));
  } catch (error) {
    log().error({ msg: "app.run failed", error: serializeError(error) });
    throw error;
  } finally {
    while (work.length > 0) await Promise.all(work.splice(0));
  }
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
    // Errors name the route template, never the URL: it holds the Interaction token.
    log.error({ msg: "Answering through the callback endpoint failed", error: serializeError(error) });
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
  let data: DataOf<E> | undefined;
  let answer: Answer | undefined;
  try {
    data = await dataFor(options, log);
  } catch {
    // The bot's own code does not run without its Bot Data: no Middleware, no Error Renderer.
    answer = defaultError(undefined, true);
  }
  const c = new Context<E>({ interaction, env: options.env, data: data as DataOf<E>, platform: options.platform, logger: log, credentials, client, rest });
  try {
    answer ??= await toAnswer(await dispatch(built, c), interaction, client.route);
  } catch (error) {
    if (!isAutocomplete) return { answer: await renderError(built, error, c), c };
    log.error({ msg: "Autocomplete failed", error: serializeError(error) });
  }
  // A message is no answer to autocomplete, such as one from Middleware that stops the Command: the user sees no suggestions.
  if (!answer || (isAutocomplete && answer.response.type !== ResponseType.ApplicationCommandAutocompleteResult)) answer = { response: NO_CHOICES, files: [] };
  return { answer, c };
}

/**
 * What every entry logged while answering an Interaction carries: its id and type, the Command or
 * the handler (the `custom_id` prefix, never its Custom ID State), guild and user.
 */
function logFields(interaction: Interaction): Record<string, unknown> {
  const { data, member, user, guild_id } = interaction as {
    data?: { name?: string; custom_id?: string };
    member?: { user?: { id: string } };
    user?: { id: string };
    guild_id?: string;
  };
  // What is undefined is not logged.
  return {
    interactionId: interaction.id,
    interactionType: interaction.type,
    command: data?.name,
    handler: data?.custom_id && prefixOf(data.custom_id)[0],
    guildId: guild_id,
    userId: (member?.user ?? user)?.id,
  };
}

const hasType = (value: unknown): value is { type: number } => typeof (value as { type?: unknown } | null)?.type === "number";

const isInteraction = (value: unknown): value is Interaction => hasType(value) && typeof (value as { id?: unknown }).id === "string";

const notVerified = () => new Response("Invalid request signature", { status: 401 });
export const serverError = () => new Response("Internal Server Error", { status: 500 });
const badRequest = () => new Response("Not an Interaction or Webhook Event", { status: 400 });
