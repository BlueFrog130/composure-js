import type { AllowedMentions, Upload } from "./message-parts.ts";
import { type Interaction, type InteractionResponse, InteractionType, MessageFlags, ResponseType } from "./discord.ts";
import { ResponseError } from "./errors.ts";
import type { JSX } from "./jsx-runtime.ts";
import { isNode } from "./jsx/node.ts";
import { allowedMentions, LIMITS, render } from "./jsx/render.ts";
import { ComponentType } from "./tags.ts";

const EPHEMERAL = Symbol.for("composurejs.ephemeral");
const UPDATE = Symbol.for("composurejs.update");
const RERENDER = Symbol("composurejs.rerender");
const DEFER = Symbol.for("composurejs.defer");
const REPLY = Symbol.for("composurejs.reply");

/** An Output only the invoking user sees. */
export interface EphemeralOutput {
  readonly [EPHEMERAL]: Output;
}

/** An Output replacing the message a component is on. */
export interface UpdateOutput {
  readonly [UPDATE]: Output;
}

/** How an Interaction is answered before its answer is ready. */
export interface Deferral {
  /** `message`: a loading reply (type 5), then the result edits it. `update`: acknowledge a component (type 6), then edit its message. */
  readonly kind: "message" | "update";
  /** Decided when deferring, because Discord fixes it then. */
  readonly ephemeral: boolean;
}

/** Work finished after answering (ADR 0007): `c.defer(..)` and `c.deferUpdate(..)`. */
export interface Deferred extends Deferral {
  run(): Promise<Output | void>;
}

/** An Output answering now and finishing as Background Work. */
export interface DeferredOutput {
  readonly [DEFER]: Deferred;
}

/** What a handler may return to answer an Interaction. */
export type Output = string | JSX.Element | EphemeralOutput | UpdateOutput | DeferredOutput | InteractionResponse;

export function deferredOutput(deferred: Deferred): DeferredOutput {
  return { [DEFER]: deferred };
}

/** Splits `Ephemeral(x)` into `x` and whether it was wrapped. */
export function unwrapEphemeral(output: Output): [Output, boolean] {
  return has(output, EPHEMERAL) ? [output[EPHEMERAL], true] : [output, false];
}

/** Answers with `output`, visible only to the invoking user. */
export function Ephemeral(output: Output): EphemeralOutput {
  return { [EPHEMERAL]: output };
}

/** Answers a component or modal submit by replacing the message it came from. */
export function Update(output: Output): UpdateOutput {
  return { [UPDATE]: output };
}

/** Answers a component click with a new message instead of updating the clicked one. */
export function Reply(output: Output): Output {
  return { [REPLY]: output } as unknown as Output;
}

/** @internal Markup returned from a click on a message: updates that message, or opens a returned modal. */
export function rerendered(output: Output): Output {
  return { [RERENDER]: output } as unknown as Output;
}

const has = <K extends symbol>(value: unknown, key: K): value is Record<K, K extends typeof DEFER ? Deferred : Output> =>
  typeof value === "object" && value !== null && key in value;

/** What core reads of a message already shown: a clicked message, or the last one sent. */
export interface Shown {
  flags?: number | undefined;
  content?: string | null | undefined;
  embeds?: readonly unknown[] | null | undefined;
}

export type Json = Record<string, unknown>;

const flagsOf = (message: { flags?: unknown } | undefined): number => (message?.flags as number | undefined) ?? 0;

export const hasFlag = (message: { flags?: unknown } | undefined, flag: number): boolean => (flagsOf(message) & flag) !== 0;

/** What a message that showed `shown` shows once `body` is applied to it. */
export const applied = (shown: Shown | undefined, body: Json): Shown => ({ ...shown, ...body, flags: flagsOf(shown) | flagsOf(body) });

/** Text as a message body, checked against Discord's rules for `content`. */
export function textBody(text: string): Json {
  if (text.trim() === "") throw new ResponseError("Discord rejects empty messages");
  return checkBody({ content: text });
}

/** Checks what Discord rejects in any message body, however it was written. */
export function checkBody<T extends object>(body: T): T {
  const { content, embeds } = body as Shown;
  if (hasFlag(body, MessageFlags.IsComponentsV2) && (content || embeds?.length)) {
    throw new ResponseError("A Components V2 message (IS_COMPONENTS_V2) cannot carry content or embeds");
  }
  // Discord counts characters, not UTF-16 units.
  const { length } = [...(content || "")];
  if (length > LIMITS.contentLength) throw new ResponseError(`Text is ${length} characters; the limit is ${LIMITS.contentLength}`);
  return body;
}

/**
 * `body` as an edit of the message `shown`. Discord never lets a message leave Components V2, so
 * text goes onto one as a Text Display, and a View replacing text has to clear it. An edit cannot
 * change whether a message is ephemeral, so that flag goes.
 */
export function asEdit(body: Json, shown: Shown = {}): Json {
  let { flags: _, ...rest } = body;
  let flags = flagsOf(body) & ~MessageFlags.Ephemeral;
  const wasV2 = hasFlag(shown, MessageFlags.IsComponentsV2);
  if (hasFlag(body, MessageFlags.IsComponentsV2)) {
    if (!wasV2) rest = { ...(shown.content && { content: null }), ...(shown.embeds?.length && { embeds: [] }), ...rest };
  } else if (wasV2 && rest.content) {
    const { content, components = [], ...other } = rest;
    rest = { ...other, components: [{ type: ComponentType.Text, content }, ...(components as unknown[])] };
    flags |= MessageFlags.IsComponentsV2;
  }
  return flags ? { ...rest, flags } : rest;
}

/**
 * `body` with who its text may ping, unless it says so itself (ADR 0042): `allowed`, by default users
 * and never roles or everyone. Left out of the body, Discord would decide, and for an edit by the
 * kind of message it is, whatever was allowed when it was sent. A reply's author is a user too.
 */
export function withMentions(body: Json, allowed: AllowedMentions = { parse: ["users"] }): Json {
  const { content, components, message_reference: reply } = body;
  if (body.allowed_mentions || !(content || components || reply)) return body;
  return { ...body, allowed_mentions: allowedMentions({ ...(reply ? { repliedUser: allowed.parse?.includes("users") ?? false } : {}), ...allowed }) };
}

/** `response` with who its message may ping; anything but a message is left as it is. */
export function respond(response: InteractionResponse, allowed: AllowedMentions | undefined): InteractionResponse {
  const { type, data } = response as { type: number; data?: Json };
  const sends = type === ResponseType.ChannelMessageWithSource || type === ResponseType.UpdateMessage;
  return sends && data ? ({ ...response, data: withMentions(data, allowed) } as InteractionResponse) : response;
}

/** The message a click came from, or the one whose button opened the submitted modal. */
export function sourceMessage(interaction: Interaction): Shown | undefined {
  const { type, message } = interaction as { type: number; message?: Shown };
  return type === InteractionType.MessageComponent || type === InteractionType.ModalSubmit ? message : undefined;
}

/** An InteractionResponse plus the files that must go with it. */
export interface Answer {
  response: InteractionResponse;
  files: Upload[];
  /** Work to run after answering, for deferred answers. */
  deferred?: Deferred;
  /** What the user sees because something failed, not what a handler answered. */
  failed?: boolean;
}

/** The message body an Answer carries. */
export const dataOf = (answer: Answer): Json => ((answer.response as { data?: unknown }).data ?? {}) as Json;

/** Turns an Output into the JSON Discord expects for `interaction`, rendering and validating Views. */
export async function toAnswer(output: Output | undefined | void, interaction: Interaction, route?: string): Promise<Answer> {
  if (typeof output === "string") return messageAnswer(textBody(output));
  if (output instanceof Promise) return toAnswer(await output, interaction, route);
  if (has(output, EPHEMERAL)) {
    const inner = output[EPHEMERAL];
    if (has(inner, DEFER)) {
      if (inner[DEFER].kind === "update") throw new ResponseError("deferUpdate takes no Ephemeral: it edits the clicked message");
      return toAnswer(deferredOutput({ ...inner[DEFER], ephemeral: true }), interaction, route);
    }
    const answer = messageOnly("Ephemeral", await toAnswer(inner, interaction, route));
    return messageAnswer(asEphemeral(dataOf(answer)), answer.files);
  }
  if (has(output, DEFER)) {
    const deferred = output[DEFER];
    if (deferred.kind === "update") checkUpdates("deferUpdate", interaction);
    return { response: deferralResponse(deferred), files: [], deferred };
  }
  if (has(output, REPLY)) return toAnswer(output[REPLY], interaction, route);
  if (has(output, RERENDER)) {
    const answer = await toAnswer(output[RERENDER], interaction, route);
    return answer.response.type === ResponseType.ChannelMessageWithSource ? update(answer, interaction) : answer;
  }
  if (has(output, UPDATE)) {
    return update(messageOnly("Update", await toAnswer(output[UPDATE], interaction, route)), interaction);
  }
  if (isNode(output)) {
    const rendered = await render(output, { route });
    if (rendered.kind === "modal") {
      if (interaction.type === InteractionType.ModalSubmit) throw new ResponseError("A modal submit cannot be answered with another <Modal>");
      return { response: { type: ResponseType.Modal, data: rendered.data }, files: [] };
    }
    return messageAnswer(rendered.data, rendered.files);
  }
  if (typeof (output as { type?: unknown } | undefined | null)?.type === "number") {
    const response = output as InteractionResponse;
    const { type } = response;
    if (type === ResponseType.UpdateMessage || type === ResponseType.DeferredMessageUpdate) checkUpdates(`A response of type ${type}`, interaction);
    checkBody((response as { data?: object }).data ?? {});
    return { response, files: [] };
  }
  throw new ResponseError(`A handler returned ${output === undefined ? "nothing" : typeof output}; return a string, a View or a response`);
}

/** `answer`, which must send a new message. */
export function messageOnly(what: string, answer: Answer): Answer {
  if (answer.response.type !== ResponseType.ChannelMessageWithSource) throw new ResponseError(`${what} takes a new message, not an Update, a modal or a deferral`);
  return answer;
}

/** The HTTP answer a deferral sends. */
export function deferralResponse({ kind, ephemeral }: Deferral): InteractionResponse {
  if (kind === "update") return { type: ResponseType.DeferredMessageUpdate };
  return { type: ResponseType.DeferredChannelMessageWithSource, ...(ephemeral && { data: { flags: MessageFlags.Ephemeral } }) };
}

export const asEphemeral = (data: Json): Json => ({ ...data, flags: flagsOf(data) | MessageFlags.Ephemeral });

/** An Answer that sends a new message. */
export const messageAnswer = (data: object, files: Upload[] = []): Answer => ({ response: { type: ResponseType.ChannelMessageWithSource, data }, files });

/** `answer` as a replacement of the message the Interaction came from. */
function update(answer: Answer, interaction: Interaction): Answer {
  checkUpdates("Update", interaction);
  const shown = sourceMessage(interaction);
  const data = dataOf(answer);
  // A View with `ephemeral` may re-render itself: its message is ephemeral already, and stays so.
  if (hasFlag(data, MessageFlags.Ephemeral) && !hasFlag(shown, MessageFlags.Ephemeral)) throw new ResponseError("Update cannot change whether a message is ephemeral");
  return { ...answer, response: { type: ResponseType.UpdateMessage, data: asEdit(data, shown) } };
}

/** Only a click, or a modal opened by one, has a message to update. */
function checkUpdates(what: string, interaction: Interaction): void {
  if (!sourceMessage(interaction)) throw new ResponseError(`${what} needs a clicked message; after a Command, or a modal it opened, answer with a new message`);
}
