// What an answer's REST requests leave the user with: the messages Discord keeps for the
// Interaction, so a test can click what an edit or a follow-up shows.
import { type Interaction, type InteractionResponse, MessageFlags, ResponseType } from "../discord.ts";
import { applied, type Json, sourceMessage } from "../response.ts";
import type { Transport } from "../transport.ts";
import { type RecordedFile, type RecordedRequest, recordRequest } from "./transport.ts";

/** A REST request, and Discord's reply once there is one: its JSON, or undefined when it has none. */
export interface Exchange {
  request: RecordedRequest;
  ok: boolean;
  reply: Promise<Json | undefined>;
}

/** `transport`, noting each request and its reply in `exchanges`. */
export function recordExchanges(transport: Transport, exchanges: Exchange[]): Transport {
  return async (request) => {
    const exchange: Exchange = { request: await recordRequest(request.clone()), ok: false, reply: Promise.resolve(undefined) };
    exchanges.push(exchange);
    const response = await transport(request);
    exchange.ok = response.ok;
    // Not waited for here: a body that stalls is the client's to time out.
    exchange.reply = response
      .clone()
      .json()
      .then(
        (json) => json as Json,
        () => undefined,
      );
    return response;
  };
}

/** A message as Discord keeps it. */
export interface SentMessage {
  data: Json;
  files: readonly RecordedFile[];
}

/** The message `response` shows, if it is one: a new message, or the clicked one as it is now. */
export function shownBy(response: InteractionResponse | undefined, interaction: Interaction | undefined): Json | undefined {
  const source = interaction && (sourceMessage(interaction) as Json | undefined);
  const { type, data = {} } = (response ?? {}) as { type?: number; data?: Json };
  if (type === ResponseType.ChannelMessageWithSource) return data;
  if (type === ResponseType.UpdateMessage) return applied(source, data) as Json;
  return type === ResponseType.DeferredMessageUpdate ? source : undefined;
}

const WEBHOOK = /^\/webhooks\/\d+\/[^/?]+(?:\/messages\/([^/?]+))?(?:\?|$)/;
const ORIGINAL = "@original";

/** The messages the answer and the `exchanges` after it leave, the last one sent or edited at the end. */
export async function messagesAfter(
  response: InteractionResponse | undefined,
  files: readonly RecordedFile[],
  interaction: Interaction | undefined,
  exchanges: readonly Exchange[],
): Promise<SentMessage[]> {
  const messages = new Map<string, SentMessage>();
  const put = (id: string, message: SentMessage) => {
    messages.delete(id);
    messages.set(id, message);
  };
  const edit = (id: string, body: Json, sent: readonly RecordedFile[], reply: Json | undefined) => {
    const before = messages.get(id);
    // An edit cannot change whether a message is ephemeral.
    const data = applied(before?.data, { ...body, flags: ((body.flags as number | undefined) ?? 0) & ~MessageFlags.Ephemeral });
    put(id, { data: { ...data, ...(reply?.id !== undefined && { id: reply.id }) }, files: sent.length > 0 ? sent : (before?.files ?? []) });
  };

  const shown = shownBy(response, interaction);
  let loading: Json | undefined;
  if (shown) put(ORIGINAL, { data: shown, files });
  else if (response?.type === ResponseType.DeferredChannelMessageWithSource) loading = { flags: (response as { data?: Json }).data?.flags ?? 0 };

  for (const { request, ok, reply } of exchanges) {
    const { method, path, json, files } = request;
    const match = ok && WEBHOOK.exec(path);
    if (!match) continue;
    const id = match[1] ?? (loading ? ORIGINAL : undefined);
    const body = (json ?? {}) as Json;
    if (method === "DELETE" && id) {
      messages.delete(id);
      if (id === ORIGINAL) loading = undefined;
    } else if (id && (method === "PATCH" || method === "POST")) {
      // A follow-up to a loading reply takes its place, and is as private as that is.
      if (id === ORIGINAL && loading) put(id, { data: loading, files: [] });
      if (id === ORIGINAL) loading = undefined;
      if (messages.has(id)) edit(id, body, files, await reply);
    } else if (method === "POST") {
      const sent = await reply;
      const key = typeof sent?.id === "string" ? sent.id : `follow-up ${messages.size}`;
      put(key, { data: { ...body, ...(sent?.id !== undefined && { id: sent.id }) }, files });
    }
  }
  return [...messages.values()];
}

/** `message` as the one a click or a modal submit comes from. */
export function asSource(message: Json): Json {
  const { allowed_mentions: _, ...rest } = message;
  return { components: [], flags: 0, ...rest };
}
