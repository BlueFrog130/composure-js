// Auto Defer (ADR 0027), and delivering an answer once its Interaction has been deferred (ADR 0007).
import type { Built } from "./app.ts";
import type { Context } from "./context.ts";
import { type Interaction, InteractionType, MessageFlags, ResponseType } from "./discord.ts";
import { ownerOf } from "./dispatch.ts";
import { defaultError, renderError } from "./error-renderer.ts";
import { DiscordApiError, ResponseError } from "./errors.ts";
import { isNode } from "./jsx/node.ts";
import { serializeError } from "./log.ts";
import { type Answer, asEphemeral, dataOf, type Deferral, deferralResponse, type Deferred, hasFlag, rerendered, sourceMessage, toAnswer } from "./response.ts";
import { messageBody } from "./rest/message.ts";
import type { Env } from "./types.ts";

/** What the user has while the answer is pending: a loading reply, or the clicked message as it was. */
export interface Sent {
  /** `deleted`: the loading reply made way for a private answer. */
  kind: Deferral["kind"] | "deleted";
  ephemeral: boolean;
}

/** An Interaction's answer, and the Context it was made with. */
export interface Answered<E extends Env> {
  answer: Answer;
  c: Context<E>;
}

export const TIMED_OUT = Symbol("composurejs.timedOut");

export async function raceTimer<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => (timer = setTimeout(resolve, ms, TIMED_OUT)));
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether this Interaction gets Auto Defer, how long to wait, and what deferring sends (ADR 0027).
 * Commands, clicks and modal submits; never Ping or autocomplete, which cannot be deferred.
 */
export function autoDeferOf<E extends Env>(built: Built<E>, interaction: Interaction, receivedAt: number): { wait: number; deferral: Deferral } | undefined {
  const { type } = interaction;
  const canDefer = type === InteractionType.ApplicationCommand || type === InteractionType.MessageComponent || type === InteractionType.ModalSubmit;
  if (built.autoDeferAfter === undefined || !canDefer) return undefined;
  const { autoDefer } = ownerOf(built, interaction);
  if (autoDefer === false) return undefined;
  const kind = sourceMessage(interaction) ? "update" : "message";
  return { wait: Math.max(0, built.autoDeferAfter - (Date.now() - receivedAt)), deferral: { kind, ephemeral: kind === "message" && autoDefer === "ephemeral" } };
}

/**
 * Background Work after a deferral: waits for the work of a `c.defer` or `c.deferUpdate`, then
 * delivers the answer. When that fails, the Error Renderer's output goes out instead.
 *
 * `answer` is what the handler returned. `sent` is how Discord was answered meanwhile, which is not
 * always what the handler asked for: Auto Defer may have answered first (ADR 0027).
 */
export async function finishDeferred<E extends Env>(built: Built<E>, { answer, c }: Answered<E>, sent: Sent): Promise<void> {
  const { deferred } = answer;
  const ephemeral = deferred?.ephemeral ?? hasFlag(dataOf(answer), MessageFlags.Ephemeral);
  // A raw deferral (`{ type: 5 }`) that Auto Defer already sent: the handler finishes it itself.
  if (!deferred && sent.kind !== "deleted" && answer.response.type === deferralResponse({ kind: sent.kind, ephemeral }).type && (sent.ephemeral || !ephemeral)) return;
  // What replaces an answer that failed takes the loading reply's place; a click has none, so it is a
  // private follow-up and the message keeps its state (composure-rs ADR 0006).
  const report = (ready: Answer) => deliver(c, ready, ephemeral || sent.kind !== "message", sent);
  const log = (error: unknown) => c.log.error({ msg: "Reporting failed deferred work failed", error: serializeError(error) });
  try {
    const ready = deferred ? await runWork(c, deferred) : answer;
    if (ready) await deliver(c, ready, ephemeral, sent);
  } catch (error) {
    let refused = error;
    try {
      // An answer that already reports a failure is not rendered again.
      if (!answer.failed) return await report(await renderError(built, error, c, false));
    } catch (reportError) {
      refused = reportError;
    }
    log(refused);
    // Discord refused the Error Renderer's output: the default message is always one it accepts.
    if (refused instanceof DiscordApiError && built.onError) await report(defaultError(error, false)).catch(log);
  }
}

/** The answer a `c.defer` or `c.deferUpdate` ends with; undefined when a `deferUpdate` changes nothing. */
async function runWork<E extends Env>(c: Context<E>, deferred: Deferred): Promise<Answer | undefined> {
  const output = await deferred.run();
  if (deferred.kind === "update") {
    if (output === undefined) return undefined;
    // Text and markup edit the clicked message; `c.reply(..)` and `c.ephemeral(..)` are new ones.
    return toAnswer(typeof output === "string" || isNode(output) ? rerendered(output) : output, c.interaction, c.client.route);
  }
  const answer = await toAnswer(output, c.interaction, c.client.route);
  if (answer.response.type === ResponseType.UpdateMessage) throw new ResponseError("c.defer ends in a new message; c.deferUpdate changes the clicked one");
  if (!deferred.ephemeral && hasFlag(dataOf(answer), MessageFlags.Ephemeral)) {
    throw new ResponseError("Ephemerality is decided when deferring, as Discord fixes it then: c.defer(work, { ephemeral: true })");
  }
  return answer;
}

/**
 * The one way an answer reaches the user once its Interaction was deferred. A private answer never
 * goes where others can see it: when the loading reply is public, it is deleted first.
 */
async function deliver<E extends Env>(c: Context<E>, answer: Answer, ephemeral: boolean, sent: Sent): Promise<void> {
  const { files, response } = answer;
  const data = dataOf(answer);
  if (response.type === ResponseType.UpdateMessage) {
    await c.client.editOriginal(messageBody(data, files));
    return;
  }
  if (response.type !== ResponseType.ChannelMessageWithSource) {
    throw new ResponseError("A deferred Interaction can only be answered with a message: open a modal or launch an Activity before other slow work, or set autoDefer: false");
  }
  const isPrivate = ephemeral || hasFlag(data, MessageFlags.Ephemeral);
  const body = messageBody(isPrivate ? asEphemeral(data) : data, files);
  if (sent.kind === "message") {
    if (sent.ephemeral || !isPrivate) {
      await c.client.editOriginal(body);
      return;
    }
    if (!answer.failed) c.log.warn({ msg: 'A public Auto Defer was answered ephemerally; set autoDefer: "ephemeral" on the Command' });
    // If this fails nothing private is sent: Discord turns a follow-up into an edit of the loading reply.
    await c.client.deleteOriginal();
    sent.kind = "deleted";
  }
  await c.client.followup(body);
}
