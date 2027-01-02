// REST authorized by an Interaction's token (ADR 0006): follow-ups and the original response.
// Needs no bot token; valid for 15 minutes after the Interaction.
import type { Upload } from "../message-parts.ts";
import { type InteractionResponse, MessageFlags } from "../discord.ts";
import { DiscordApiError } from "../errors.ts";
import { type RequestBody, type ResponseBody, RestClient, type RestOptions } from "./client.ts";
import { type MessageInput, toMessageBody } from "./message.ts";
import { applied, asEdit, hasFlag, type Json, respond, type Shown, withMentions } from "../response.ts";
import * as ROUTES from "./routes.ts";
import { multipart } from "../transport.ts";

type EditBody = RequestBody<"update_original_webhook_message">;
type Message = ResponseBody<"get_original_webhook_message">;

/**
 * How long after the Interaction its first answer may still be on its way: Discord allows 3 seconds,
 * plus the time it takes to register. A 404 after that is final (an expired token, a deleted message).
 */
const LANDING_MS = 4000;
const ORIGINAL = "@original";

export class InteractionClient {
  readonly #rest: RestClient;
  readonly #params: { webhook_id: string; webhook_token: string };
  readonly #createdAt = Date.now();
  /** What the original response and the follow-ups show, as far as this client knows, by message id. */
  readonly #shown = new Map<string, Shown>();
  /** @internal The Owning Route Views sent through this client mark their handlers with (ADR 0026); set by dispatch. */
  route: string | undefined;

  constructor(
    readonly applicationId: string,
    readonly interactionId: string,
    readonly token: string,
    options: RestOptions = {},
  ) {
    this.#rest = new RestClient(undefined, options);
    this.route = options.route;
    this.#params = { webhook_id: applicationId, webhook_token: token };
  }

  /** @internal Notes what a message shows now, so an edit of it is one Discord accepts. */
  note(shown: Shown, id = ORIGINAL): void {
    this.#shown.set(id, shown);
  }

  getOriginal(): Promise<Message> {
    return this.#onceAnswered(() => this.#rest.request(ROUTES.getOriginalResponse, { params: this.#params }));
  }

  /**
   * Edits the original response with a View, text or raw body. Retries briefly on 404, since
   * Background Work can reach Discord before the deferred reply is registered (ADR 0007).
   */
  async editOriginal(message: MessageInput<EditBody>): Promise<ResponseBody<"update_original_webhook_message">> {
    return this.#edit(ORIGINAL, message, (body, files) => this.#onceAnswered(() => this.#rest.request(ROUTES.editOriginalResponse, { params: this.#params, body, files })));
  }

  /** Deletes the original response. Retries briefly on 404, as {@link editOriginal} does. */
  deleteOriginal(): Promise<undefined> {
    return this.#onceAnswered(() => this.#rest.request(ROUTES.deleteOriginalResponse, { params: this.#params }));
  }

  /**
   * Sends a follow-up message; `Ephemeral(..)` makes it visible only to the invoking user. Retries
   * briefly on 404, as {@link editOriginal} does.
   */
  async followup(message: MessageInput<RequestBody<"execute_webhook">>): Promise<Message> {
    const { json, files } = await toMessageBody(message, { ephemeral: true, route: this.route });
    const body = withMentions(json, this.#rest.allowedMentions);
    // Safe to repeat although it is a POST: a 404 means Discord created nothing.
    const sent = await this.#onceAnswered(() => this.#rest.request(ROUTES.executeWebhook, { params: this.#params, query: { wait: true }, body, files }));
    if (sent?.id) this.note(json, sent.id);
    return sent;
  }

  getFollowup(messageId: string): Promise<Message> {
    return this.#rest.request(ROUTES.getFollowup, { params: { ...this.#params, message_id: messageId } });
  }

  editFollowup(messageId: string, message: MessageInput<RequestBody<"update_webhook_message">>): Promise<Message> {
    return this.#edit(messageId, message, (body, files) => this.#rest.request(ROUTES.editFollowup, { params: { ...this.#params, message_id: messageId }, body, files }));
  }

  deleteFollowup(messageId: string): Promise<undefined> {
    return this.#rest.request(ROUTES.deleteFollowup, { params: { ...this.#params, message_id: messageId } });
  }

  /** Answers the Interaction through the callback endpoint instead of the HTTP response. */
  callback(answer: InteractionResponse, files: readonly Upload[] = []): Promise<unknown> {
    const response = respond(answer, this.#rest.allowedMentions);
    const params = { interaction_id: this.interactionId, interaction_token: this.token };
    if (files.length === 0) return this.#rest.request(ROUTES.createInteractionResponse, { params, body: response as RequestBody<"create_interaction_response"> });
    return this.#rest.request(ROUTES.createInteractionResponse, { params, multipart: multipart(response as { data?: object }, files) });
  }

  /** Sends `message` as an edit of `id`, fitted to what that message shows. */
  async #edit<T>(id: string, message: MessageInput<object>, send: (body: Json, files: readonly Upload[]) => Promise<T>): Promise<T> {
    const { json, files } = await toMessageBody(message, { ephemeral: hasFlag(this.#shown.get(id), MessageFlags.Ephemeral), route: this.route });
    const shown = this.#shown.get(id);
    const body = withMentions(asEdit(json, shown), this.#rest.allowedMentions);
    const result = await send(body, files);
    this.note(applied(shown, body), id);
    return result;
  }

  /** Runs `send`, again while Discord does not know the Interaction's token because its first answer has not landed (404). */
  async #onceAnswered<T>(send: () => Promise<T>): Promise<T> {
    for (let delay = 250; ; delay = Math.min(delay * 2, 1000)) {
      try {
        return await send();
      } catch (error) {
        const final = !(error instanceof DiscordApiError && error.status === 404) || Date.now() + delay > this.#createdAt + LANDING_MS;
        if (final) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
}
