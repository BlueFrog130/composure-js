// What the user sees when something fails: the App's Error Renderer, or the default message.
import type { Built } from "./app-tree.ts";
import type { Context } from "./context.ts";
import { InvalidOptionsError, UnknownCommandError, UserError } from "./errors.ts";
import { LIMITS } from "./jsx/render.ts";
import { serializeError } from "./log.ts";
import { type Answer, asEphemeral, Ephemeral, messageAnswer, messageOnly, toAnswer } from "./response.ts";
import type { Env } from "./types.ts";

export const GENERIC_ERROR_MESSAGE = "Something went wrong.";

/**
 * The Error Renderer's output as a message; the default one when it fails or returns something else.
 * Logs every error, User Errors at debug. `ephemeral` forces it private.
 */
export async function renderError<E extends Env>(built: Built<E>, error: unknown, c: Context<E>, ephemeral = true): Promise<Answer> {
  const entry = { error: serializeError(error) };
  if (error instanceof UserError) c.log.debug({ msg: "User Error", ...entry });
  else if (error instanceof UnknownCommandError) c.log.warn({ msg: "Unknown Command", ...entry });
  else if (error instanceof InvalidOptionsError) c.log.warn({ msg: "Invalid Options", ...entry });
  else c.log.error({ msg: "Handler failed", ...entry });
  if (built.onError) {
    try {
      const output = await built.onError(error, c);
      const answer = await toAnswer(ephemeral ? Ephemeral(output) : output, c.interaction, c.client.route);
      return { ...messageOnly("An Error Renderer", answer), failed: true };
    } catch (rendererError) {
      c.log.error({ msg: "Error Renderer failed", error: serializeError(rendererError) });
    }
  }
  return defaultError(error, ephemeral);
}

/**
 * What the user sees without an Error Renderer: a User Error's message, else a generic one. Never
 * empty or too long, so Discord always accepts it.
 */
export function defaultError(error: unknown, ephemeral: boolean): Answer {
  const text = error instanceof UserError ? error.message.slice(0, LIMITS.contentLength) : "";
  const data = { content: text.trim() === "" ? GENERIC_ERROR_MESSAGE : text };
  return { ...messageAnswer(ephemeral ? asEphemeral(data) : data), failed: true };
}
