// REST message bodies accept a View (ADR 0006): rendered and validated exactly as a response is.
import type { Upload } from "../message-parts.ts";
import { MessageFlags } from "../discord.ts";
import { ResponseError } from "../errors.ts";
import type { JSX } from "../jsx-runtime.ts";
import { isNode } from "../jsx/node.ts";
import { renderMessage } from "../jsx/render.ts";
import { asEphemeral, checkBody, type EphemeralOutput, hasFlag, type Json, textBody, unwrapEphemeral } from "../response.ts";
import { attachmentsOf } from "../transport.ts";

const BODY = Symbol("composurejs.messageBody");

/** A message to send: text, a View, or a raw JSON body. `Ephemeral(..)` only for follow-ups. */
export type MessageInput<Body = Record<string, unknown>> = string | JSX.Element | EphemeralOutput | MessageBody | Body;

/** A rendered message: its JSON (with `attachments` when there are files) and the files. */
export interface MessageBody {
  readonly [BODY]: true;
  json: Record<string, unknown>;
  files: Upload[];
}

/** @internal A rendered interaction response's `data` and files as a message body. */
export function messageBody(json: Record<string, unknown>, files: Upload[]): MessageBody {
  return { [BODY]: true, json: { ...json, ...(files.length > 0 && { attachments: attachmentsOf(files) }) }, files };
}

export interface MessageBodyOptions {
  /** The message may be ephemeral: a follow-up, or an edit of an ephemeral message. */
  ephemeral?: boolean;
  /** The Owning Route its handlers are marked with (ADR 0026). */
  route?: string | undefined;
}

/** Renders a MessageInput into a JSON body (plus files). */
export async function toMessageBody(input: MessageInput<object>, options: MessageBodyOptions = {}): Promise<MessageBody> {
  const body = typeof input === "object" && input !== null && BODY in input ? (input as MessageBody) : await renderBody(input, options.route);
  // Anywhere else Discord drops the flag, and everyone would see it.
  if (!options.ephemeral && hasFlag(body.json, MessageFlags.Ephemeral)) throw new ResponseError("Ephemeral only applies to interaction follow-ups");
  return body;
}

async function renderBody(input: MessageInput<object>, route: string | undefined): Promise<MessageBody> {
  const [inner, ephemeral] = unwrapEphemeral(input as never);
  let json: object;
  let files: Upload[] = [];
  if (typeof inner === "string") json = textBody(inner);
  else if (inner instanceof Promise || isNode(inner)) ({ data: json, files } = await renderMessage((await inner) as JSX.Element, { route }));
  // A symbol marks an Update or a deferral.
  else if (typeof inner !== "object" || inner === null || Object.getOwnPropertySymbols(inner).length > 0) {
    throw new ResponseError("Send text, a View or a message body; Update and deferrals only answer Interactions");
  } else json = checkBody(inner);
  return messageBody((ephemeral ? asEphemeral(json as Json) : json) as Json, files);
}
