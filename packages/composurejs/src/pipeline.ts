// The request pipeline every platform shares (ADR 0007). An entry only maps a platform call to it.
import { type App, type Built, internals } from "./app.ts";
import { prefixOf } from "./codec.ts";
import { Context, ROUTE } from "./context.ts";
import type { Credentials } from "./credentials.ts";
import { autoDeferOf, deliver, raceTimer, reportFailure, runDeferred, type Sent, TIMED_OUT } from "./defer.ts";
import { type Interaction, type InteractionResponse, InteractionType, MessageFlags, ResponseType } from "./discord.ts";
import { dispatch, NO_CHOICES } from "./dispatch.ts";
import { GENERIC_ERROR_MESSAGE, renderError } from "./error-renderer.ts";
import { DiscordApiError } from "./errors.ts";
import { decodeEvent, EventContext } from "./events.ts";
import { type Logger, serializeError, withFields } from "./log.ts";
import { type Answer, Ephemeral, toAnswer } from "./response.ts";
import type { RestOptions } from "./rest/client.ts";
import { InteractionClient } from "./rest/interaction.ts";
import type { Transport } from "./transport.ts";
import type { BindingsOf, DataOf, Env, Platform } from "./types.ts";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from "./verify.ts";

/** Largest accepted request body; larger ones are answered 413. */
export const MAX_BODY_BYTES = 1024 * 1024;

const decoder = new TextDecoder();

export interface HandleOptions<E extends Env> {
  credentials: Credentials;
  env: BindingsOf<E>;
  data: DataOf<E>;
  platform?: Platform | undefined;
  /** Overrides the App's Transport. */
  transport?: Transport | undefined;
  /** When the request arrived (ms since the epoch), for Auto Defer's threshold. Default: now. */
  receivedAt?: number | undefined;
}

/**
 * Answers one HTTP request carrying an Interaction (or, at the events path, a Webhook Event),
 * with Credentials and Bot Data already loaded. `app.fetch` loads them and calls this; use it
 * for custom routing.
 */
export async function handleInteraction<E extends Env>(app: App<E>, request: Request, options: HandleOptions<E>): Promise<Response> {
  const built = internals(app).build();
  if (new URL(request.url).pathname === built.eventsPath) return handleEvent(app, request, options);
  const read = await readSigned(built, request, options.credentials);
  if (read instanceof Response) return read;
  const interaction = read;
  if (!isInteraction(interaction)) return notAnInteraction();

  const log = interaction.type === InteractionType.Ping ? built.logger : withFields(built.logger, logFields(interaction));
  const rest = restOptions(built, options, log);
  const answering = answerInteraction(built, interaction, options, rest, log);
  const auto = autoDeferOf(built, interaction, options.receivedAt ?? Date.now());
  const first = auto ? await raceTimer(answering, auto.wait) : await answering;
  if (first === TIMED_OUT) return autoDeferred(built, interaction, answering, auto!.sent, options, rest, log);
  const { answer, c } = first;
  const client = () => c?.client ?? new InteractionClient(interaction.application_id, interaction.id, interaction.token, rest);

  if (answer.files.length > 0) return sendThroughCallback(log, interaction, answer, client());
  if (answer.deferred && c) {
    const work = runDeferred(built, c, answer.deferred);
    if (options.platform?.waitUntil) {
      options.platform.waitUntil(work);
      return Response.json(answer.response);
    }
    // No waitUntil (AWS Lambda, an untracked server): answer through the callback endpoint,
    // finish the work, then answer the HTTP request with 202 (ADR 0007).
    const sent = await sendThroughCallback(log, interaction, answer, client());
    if (sent.status === 202) await work;
    return sent;
  }
  return Response.json(answer.response);
}

/**
 * The handler is still running past the threshold: answer with the deferral now, and deliver its
 * answer as Background Work once it has one (ADR 0027).
 */
async function autoDeferred<E extends Env>(
  built: Built<E>,
  interaction: Interaction,
  answering: Promise<{ answer: Answer; c?: Context<E> }>,
  sent: Sent,
  options: HandleOptions<E>,
  rest: RestOptions,
  log: Logger,
): Promise<Response> {
  const response: InteractionResponse =
    sent.kind === "update"
      ? { type: ResponseType.DeferredMessageUpdate }
      : { type: ResponseType.DeferredChannelMessageWithSource, ...(sent.ephemeral && { data: { flags: MessageFlags.Ephemeral } }) };
  log.debug({ msg: "Auto Defer", kind: sent.kind });
  const work = (async () => {
    const { answer, c } = await answering;
    if (!c) return;
    if (answer.deferred) return runDeferred(built, c, answer.deferred, sent);
    try {
      await deliver(c, answer, sent);
    } catch (error) {
      await reportFailure(built, c, error, sent);
    }
  })().catch((error: unknown) => log.error({ msg: "Answering after Auto Defer failed", error: serializeError(error) }));
  if (options.platform?.waitUntil) {
    options.platform.waitUntil(work);
    return Response.json(response);
  }
  const client = new InteractionClient(interaction.application_id, interaction.id, interaction.token, rest);
  const answered = await sendThroughCallback(log, interaction, { response, files: [] }, client);
  if (answered.status === 202) await work;
  return answered;
}

function restOptions<E extends Env>(built: Built<E>, options: HandleOptions<E>, logger: Logger): RestOptions {
  return { transport: options.transport ?? built.transport, logger, maxRateLimitWait: built.maxRateLimitWait, timeout: built.requestTimeout };
}

/** Verifies and parses a signed request; a Response when it must be rejected. */
async function readSigned<E extends Env>(built: Built<E>, request: Request, credentials: Credentials): Promise<unknown> {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return tooLarge();
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_BODY_BYTES) return tooLarge();
  const verified = await verifySignature(credentials.publicKey, request.headers.get(SIGNATURE_HEADER), request.headers.get(TIMESTAMP_HEADER), body, {
    maxAge: built.maxSignatureAge,
  });
  if (!verified) return new Response("Invalid request signature", { status: 401 });
  try {
    return JSON.parse(decoder.decode(body)) as unknown;
  } catch {
    return notAnInteraction();
  }
}

/**
 * Answers a Webhook Event request: 204 at once, the App's Event Handler as Background Work.
 * Without a platform waitUntil the handler runs before the 204, within Discord's 3 seconds.
 */
export async function handleEvent<E extends Env>(app: App<E>, request: Request, options: HandleOptions<E>): Promise<Response> {
  const built = internals(app).build();
  const body = await readSigned(built, request, options.credentials);
  if (body instanceof Response) return body;
  if (typeof body !== "object" || body === null || typeof (body as { type?: unknown }).type !== "number") return new Response("Not a webhook event", { status: 400 });
  const { type, event } = body as { type: number; event?: unknown };
  const ack = new Response(null, { status: 204 });
  // 0 is Discord's PING; types this version does not know are ACKed and ignored.
  if (type !== 1 || !built.events) return ack;

  const decoded = decodeEvent(event);
  const log = withFields(built.logger, { event: decoded.type });
  const c = new EventContext<E>({
    env: options.env,
    data: options.data,
    platform: options.platform,
    logger: log,
    credentials: options.credentials,
    rest: restOptions(built, options, log),
  });
  const handler = built.events;
  const work = (async () => {
    try {
      await handler(c, decoded);
    } catch (error) {
      // Only logged: the event is already ACKed.
      log.error({ msg: "Event Handler failed", error: serializeError(error) });
    }
  })();
  if (options.platform?.waitUntil) options.platform.waitUntil(work);
  else await work;
  return ack;
}

/**
 * Answers through the callback endpoint (multipart when there are files), then answers the
 * HTTP request with 202. If Discord rejects it, the Interaction is still unanswered, so the
 * HTTP response carries the generic error instead.
 */
async function sendThroughCallback(log: Logger, interaction: Interaction, answer: Answer, client: InteractionClient): Promise<Response> {
  try {
    await client.callback(answer.response, answer.files);
    return new Response(null, { status: 202 });
  } catch (error) {
    // DiscordApiError names the route template, never the URL: it holds the Interaction token.
    const detail = error instanceof DiscordApiError ? { status: error.status, code: error.code, route: error.route, errors: error.errors } : { error: serializeError(error) };
    log.error({ msg: "Answering through the callback endpoint failed", ...detail });
    return Response.json((await toAnswer(Ephemeral(GENERIC_ERROR_MESSAGE), interaction.type)).response);
  }
}

async function answerInteraction<E extends Env>(
  built: Built<E>,
  interaction: Interaction,
  options: HandleOptions<E>,
  rest: RestOptions,
  log: Logger,
): Promise<{ answer: Answer; c?: Context<E> }> {
  if (interaction.type === InteractionType.Ping) return { answer: { response: { type: ResponseType.Pong }, files: [] } };

  const c = new Context<E>({
    interaction,
    env: options.env,
    data: options.data,
    platform: options.platform,
    logger: log,
    credentials: options.credentials,
    rest,
  });
  try {
    return { answer: await toAnswer(await dispatch(built, c), interaction.type, c[ROUTE]), c };
  } catch (error) {
    if (interaction.type === InteractionType.ApplicationCommandAutocomplete) {
      // A message is no answer to autocomplete; the user sees no suggestions.
      log.error({ msg: "Autocomplete failed", error: serializeError(error) });
      return { answer: { response: NO_CHOICES, files: [] }, c };
    }
    return { answer: await renderError(built, error, c), c };
  }
}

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

const tooLarge = () => new Response("Payload Too Large", { status: 413 });
const notAnInteraction = () => new Response("Not an Interaction", { status: 400 });
