// What the user sees when something fails: the App's Error Renderer, or the default message.
import type { Built } from "./app.ts";
import { type Context, ROUTE } from "./context.ts";
import { InvalidOptionsError, UnknownCommandError, UserError } from "./errors.ts";
import { serializeError } from "./log.ts";
import { type Answer, Ephemeral, type Output, toAnswer, unwrapEphemeral } from "./response.ts";
import type { Env } from "./types.ts";

export const GENERIC_ERROR_MESSAGE = "Something went wrong.";

/** The Error Renderer's output, ephemeral; logs every error except User Errors. */
export async function renderError<E extends Env>(built: Built<E>, error: unknown, c: Context<E>): Promise<Answer> {
  const output = await errorOutput(built, error, c);
  try {
    return await toAnswer(Ephemeral(unwrapEphemeral(output)[0]), c.interaction.type, c[ROUTE]);
  } catch (rendererError) {
    c.log.error({ msg: "Error Renderer failed", error: serializeError(rendererError) });
    return toAnswer(Ephemeral(defaultErrorOutput(error)), c.interaction.type);
  }
}

/** Logs `error` (User Errors at debug) and asks the Error Renderer what the user sees. */
export async function errorOutput<E extends Env>(built: Built<E>, error: unknown, c: Context<E>): Promise<Output> {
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

/** What the user sees without an Error Renderer: a User Error's message, else a generic one. */
export function defaultErrorOutput(error: unknown): string {
  return error instanceof UserError ? error.message : GENERIC_ERROR_MESSAGE;
}
