// Auto Defer (ADR 0027), and delivering an answer once its Interaction has been deferred (ADR 0007).
import type { Built } from "./app.ts";
import type { AutoDeferSetting } from "./command.ts";
import type { Context } from "./context.ts";
import { type Interaction, InteractionType, MessageFlags, ResponseType } from "./discord.ts";
import { type CommandData, leafOf, ownerOf } from "./dispatch.ts";
import { defaultError, renderError } from "./error-renderer.ts";
import { DiscordApiError, ResponseError } from "./errors.ts";
import { isNode } from "./jsx/node.ts";
import { type Logger, serializeError } from "./log.ts";
import { type Answer, asEphemeral, dataOf, type Deferral, deferralResponse, type Deferred, hasFlag, rerendered, sourceMessage, toAnswer } from "./response.ts";
import type { InteractionClient } from "./rest/interaction.ts";
import { messageBody } from "./rest/message.ts";
import type { Env } from "./types.ts";

/** What the user has while the answer is pending: a loading reply, or the clicked message as it was. */
export interface Sent {
  /** `deleted`: the loading reply made way for a private answer. */
  kind: Deferral["kind"] | "deleted";
  ephemeral: boolean;
}

export const REPORT_FAILED = "Reporting failed deferred work failed";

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
  if (built.autoDeferAfter === undefined) return undefined;
  let setting: AutoDeferSetting | undefined;
  let kind: Deferral["kind"];
  switch (interaction.type) {
    case InteractionType.ApplicationCommand: {
      // Read with care, as everything before dispatch: what Discord sends may not match the types.
      const data = interaction.data as typeof interaction.data | undefined;
      const command = built.commands.get(`${data?.type}:${data?.name}`)?.command;
      setting = leafOf(command, data as CommandData)?.autoDefer ?? command?.autoDefer;
      kind = "message";
      break;
    }
    case InteractionType.MessageComponent:
    case InteractionType.ModalSubmit: {
      setting = ownerOf(built, interaction).autoDefer;
      kind = sourceMessage(interaction) ? "update" : "message";
      break;
    }
    default:
      return undefined;
  }
  if (setting === false) return undefined;
  return { wait: Math.max(0, built.autoDeferAfter - (Date.now() - receivedAt)), deferral: { kind, ephemeral: kind === "message" && setting === "ephemeral" } };
}

/**
 * Background Work after a deferral: waits for the work of a `c.defer` or `c.deferUpdate`, then
 * delivers the answer. When that fails, the Error Renderer's output goes out instead.
 *
 * `answer` is what the handler returned. `sent` is how Discord was answered meanwhile, which is not
 * always what the handler asked for: Auto Defer may have answered first (ADR 0027).
 */
export async function finishDeferred<E extends Env>(built: Built<E>, c: Context<E>, answer: Answer, sent: Sent): Promise<void> {
  const { deferred } = answer;
  const ephemeral = deferred?.ephemeral ?? hasFlag(dataOf(answer), MessageFlags.Ephemeral);
  // A raw deferral (`{ type: 5 }`) that Auto Defer already sent: the handler finishes it itself.
  if (!deferred && sent.kind !== "deleted" && answer.response.type === deferralResponse({ kind: sent.kind, ephemeral }).type && (sent.ephemeral || !ephemeral)) return;
  try {
    const ready = deferred ? await runWork(c, deferred) : answer;
    if (ready) await deliver(c.client, c.log, ready, ephemeral, sent);
  } catch (error) {
    await reportFailure(built, c, error, ephemeral, sent);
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
  if (answer.response.type === ResponseType.UpdateMessage) throw new ResponseError("c.defer ends in a new message; use c.deferUpdate to change the clicked one");
  if (!deferred.ephemeral && hasFlag(dataOf(answer), MessageFlags.Ephemeral)) {
    throw new ResponseError("Ephemerality is decided when deferring, as Discord fixes it then: c.defer(work, { ephemeral: true })");
  }
  return answer;
}

/**
 * The one way an answer reaches the user once its Interaction was deferred. A private answer never
 * goes where others can see it: when the loading reply is public, it is deleted first.
 */
export async function deliver(client: InteractionClient, log: Logger, answer: Answer, ephemeral: boolean, sent: Sent): Promise<void> {
  const { response, files } = answer;
  const data = dataOf(answer);
  switch (response.type) {
    case ResponseType.ChannelMessageWithSource:
      break;
    case ResponseType.UpdateMessage:
      await client.editOriginal(messageBody(data, files));
      return;
    case ResponseType.Modal:
      throw new ResponseError("A modal cannot open once the Interaction was deferred: open it before other slow work, or set autoDefer: false");
    case ResponseType.LaunchActivity:
      throw new ResponseError("An Activity cannot launch once the Interaction was deferred: launch it before other slow work, or set autoDefer: false");
    case ResponseType.DeferredChannelMessageWithSource:
    case ResponseType.DeferredMessageUpdate:
      throw new ResponseError("Deferred work cannot defer again");
    default:
      throw new ResponseError(`A response of type ${response.type} cannot follow a deferral`);
  }
  const isPrivate = ephemeral || hasFlag(data, MessageFlags.Ephemeral);
  const body = messageBody(isPrivate ? asEphemeral(data) : data, files);
  if (sent.kind === "message") {
    if (sent.ephemeral || !isPrivate) {
      await client.editOriginal(body);
      return;
    }
    if (!answer.failed) log.warn({ msg: 'A public Auto Defer was answered ephemerally; set autoDefer: "ephemeral" on the Command' });
    // If this fails nothing private is sent: Discord turns a follow-up into an edit of the loading reply.
    await client.deleteOriginal();
    sent.kind = "deleted";
  }
  await client.followup(body);
}

/**
 * The Error Renderer's output for an answer that failed after deferring. It replaces the loading
 * reply; a click has none, so it is an ephemeral follow-up and the message keeps its state
 * (composure-rs ADR 0006).
 */
async function reportFailure<E extends Env>(built: Built<E>, c: Context<E>, error: unknown, ephemeral: boolean, sent: Sent): Promise<void> {
  const report = (answer: Answer) => deliver(c.client, c.log, answer, ephemeral || sent.kind !== "message", sent);
  const failed = (reportError: unknown) => c.log.error({ msg: REPORT_FAILED, error: serializeError(reportError) });
  try {
    await report(await renderError(built, error, c, false));
  } catch (reportError) {
    failed(reportError);
    // Discord refused the Error Renderer's output: the default message is always one it accepts.
    if (reportError instanceof DiscordApiError && built.onError) await report(defaultError(error, false)).catch(failed);
  }
}
