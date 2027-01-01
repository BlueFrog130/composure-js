// What the user sees when something fails: the App's Error Renderer, or the default message.
import type { Built } from "./app.ts";
import type { Context } from "./context.ts";
import { ResponseType } from "./discord.ts";
import { InvalidOptionsError, ResponseError, UnknownCommandError, UserError } from "./errors.ts";
import { LIMITS } from "./jsx/render.ts";
import { serializeError } from "./log.ts";
import { type Answer, asEphemeral, Ephemeral, messageAnswer, type Output, toAnswer } from "./response.ts";
import type { Env } from "./types.ts";

export const GENERIC_ERROR_MESSAGE = "Something went wrong.";

/**
 * The Error Renderer's output as a message; the default one when it fails or returns something else.
 * Logs every error except User Errors. `ephemeral` forces it private.
 */
export async function renderError<E extends Env>(built: Built<E>, error: unknown, c: Context<E>, ephemeral = true): Promise<Answer> {
  const output = await errorOutput(built, error, c);
  try {
    const answer = await toAnswer(ephemeral ? Ephemeral(output) : output, c.interaction, c.client.route);
    if (answer.response.type !== ResponseType.ChannelMessageWithSource) throw new ResponseError("An Error Renderer returns a message, not an Update, a modal or a deferral");
    return { ...answer, failed: true };
  } catch (rendererError) {
    c.log.error({ msg: "Error Renderer failed", error: serializeError(rendererError) });
    return defaultError(error, ephemeral);
  }
}

/** The default message for `error`, one Discord always accepts. */
export function defaultError(error: unknown, ephemeral: boolean): Answer {
  const data = { content: defaultErrorOutput(error) };
  return { ...messageAnswer(ephemeral ? asEphemeral(data) : data), failed: true };
}

/** Logs `error` (User Errors at debug) and asks the Error Renderer what the user sees. */
async function errorOutput<E extends Env>(built: Built<E>, error: unknown, c: Context<E>): Promise<Output> {
  const entry = { error: serializeError(error) };
  if (error instanceof UserError) c.log.debug({ msg: "User Error", ...entry });
  else if (error instanceof UnknownCommandError) c.log.warn({ msg: "Unknown Command", ...entry });
  else if (error instanceof InvalidOptionsError) c.log.warn({ msg: "Invalid Options", ...entry });
  else c.log.error({ msg: "Handler failed", ...entry });
  try {
    return built.onError ? await built.onError(error, c) : defaultErrorOutput(error);
  } catch (rendererError) {
    c.log.error({ msg: "Error Renderer failed", error: serializeError(rendererError) });
    return defaultErrorOutput(error);
  }
}

/** What the user sees without an Error Renderer: a User Error's message, else a generic one; never empty or too long. */
export function defaultErrorOutput(error: unknown): string {
  const text = error instanceof UserError ? error.message.slice(0, LIMITS.contentLength) : "";
  return text.trim() === "" ? GENERIC_ERROR_MESSAGE : text;
}
