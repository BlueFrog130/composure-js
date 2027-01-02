import { App, type AppOptions } from "./app.ts";
import {
  command,
  type CommandConfig,
  entryPoint,
  type EntryPointConfig,
  group,
  type GroupConfig,
  messageCommand,
  type MessageCommandConfig,
  userCommand,
  type UserCommandConfig,
} from "./command.ts";
import type { Middleware } from "./middleware.ts";
import type { Options } from "./options.ts";
import type { Env, RegisteredEnv } from "./types.ts";

/**
 * Definers bound to one Env, for code that serves more than one bot (TypeScript cannot infer
 * Options while `E` is given explicitly). A bot declares its Env once in `Register` instead, which
 * also reaches `onClick`, `onSelect` and `onSubmit`:
 *
 * ```ts
 * export const { command, middleware } = createFactory<BotEnv>()
 * ```
 */
export function createFactory<E extends Env = RegisteredEnv>() {
  return {
    app: (options?: AppOptions<E>) => new App<E>(options),
    command: <O extends Options = {}>(config: CommandConfig<E, O>) => command<O, E>(config),
    group: (config: GroupConfig<E>) => group<E>(config),
    userCommand: (config: UserCommandConfig<E>) => userCommand<E>(config),
    messageCommand: (config: MessageCommandConfig<E>) => messageCommand<E>(config),
    entryPoint: (config: EntryPointConfig<E>) => entryPoint<E>(config),
    middleware: (fn: Middleware<E>): Middleware<E> => fn,
  };
}
