// Runs the Route or Inline Handler an Interaction addresses, inside its middleware.
import type {
  APIApplicationCommandAutocompleteInteraction,
  APIApplicationCommandInteractionDataBasicOption,
  APIApplicationCommandInteractionDataOption,
  APIApplicationCommandInteraction,
  APIInteractionDataResolved,
  APIMessage,
} from "discord-api-types/v10";
import type { CustomIdHandler } from "./app.ts";
import type { Built, RouteEntry } from "./app-tree.ts";
import { FAIL, ROUTE_KEY_LENGTH, splitRoute } from "./codec.ts";
import type { AnyCommand, AutoDeferSetting, Command } from "./command.ts";
import type { Context } from "./context.ts";
import { type Interaction, type InteractionResponse, InteractionType, ResponseType } from "./discord.ts";
import { GENERIC_ERROR_MESSAGE } from "./error-renderer.ts";
import { InvalidOptionsError, UnknownCommandError } from "./errors.ts";
import { dispatchHandler, isHandlerId } from "./handlers.ts";
import { isNode } from "./jsx/node.ts";
import { LIMITS } from "./jsx/render.ts";
import { runChain } from "./middleware.ts";
import { type Choice, resolveOptions, resolveUser } from "./options.ts";
import { Ephemeral, type Output, rerendered, sourceMessage } from "./response.ts";
import type { Env } from "./types.ts";

export const OUTDATED_MESSAGE = "This message is outdated.";

export const NO_CHOICES: InteractionResponse = { type: ResponseType.ApplicationCommandAutocompleteResult, data: { choices: [] } };

export function dispatch<E extends Env>(built: Built<E>, c: Context<E>): Promise<Output> {
  const { interaction } = c;
  // A click runs the middleware of the Command that rendered the handler, its Owning Route
  // (ADR 0026); one that no longer exists gets the Fallback, never a shorter chain.
  const { entry, route, customId } = ownerOf(built, interaction);
  if (entry) c.client.route = route;
  return runChain(entry?.chain ?? built.middleware, c, async () => {
    switch (interaction.type) {
      case InteractionType.ApplicationCommand:
        if (!entry) throw new UnknownCommandError(interaction.data.name);
        return invokeCommand(entry.command, c as Context<E, APIApplicationCommandInteraction>);
      case InteractionType.ApplicationCommandAutocomplete:
        return entry ? autocomplete(entry.command, c as Context<E, APIApplicationCommandAutocompleteInteraction>) : NO_CHOICES;
      case InteractionType.MessageComponent:
      case InteractionType.ModalSubmit: {
        const output = route !== undefined && !entry ? FAIL : await dispatchHandler(c, customId);
        if (output !== FAIL) return rerender(output, interaction);
        const { custom_id } = interaction.data;
        const other = isHandlerId(custom_id) ? undefined : await built.onCustomId?.(c as Parameters<CustomIdHandler<E>>[0], custom_id);
        if (other !== undefined) return rerender(other, interaction);
        // An unknown handler id or route, or captures that no longer decode: the Fallback (ADR 0015).
        c.log.debug({ msg: "Fallback" });
        return Ephemeral(OUTDATED_MESSAGE);
      }
      default:
        // A kind this version does not know (ADR 0003): answer, never crash.
        c.log.warn({ msg: "Unknown interaction type" });
        return Ephemeral(GENERIC_ERROR_MESSAGE);
    }
  });
}

/** The top-level Command an Interaction belongs to: the one it names, or the one that rendered its handler. */
interface Owner<E extends Env> {
  /** Undefined when this version of the bot has no such Command. */
  entry: RouteEntry<E> | undefined;
  /** What the handlers rendered for this Interaction are marked with. */
  route: string | undefined;
  /** A handler's `custom_id` without the route. */
  customId: string;
  autoDefer: AutoDeferSetting | undefined;
}

/**
 * Finds the Owner, reading the data with care: it may not match the types.
 *
 * A route names only the top-level Command, so a subcommand's own Auto Defer setting follows its
 * key as one character, `0` for `false` and `1` for `"ephemeral"` (ADR 0027). Without one, the
 * Command's applies.
 */
export function ownerOf<E extends Env>(built: Built<E>, interaction: Interaction): Owner<E> {
  const data = ((interaction as { data?: unknown }).data ?? {}) as CommandData & { custom_id?: string };
  const { route, customId } = splitRoute(data.custom_id ?? "");
  if (route !== undefined) {
    const entry = built.routes.get(route.slice(0, ROUTE_KEY_LENGTH));
    const mark = route[ROUTE_KEY_LENGTH];
    return { entry, route, customId, autoDefer: mark === "0" ? false : mark === "1" ? "ephemeral" : entry?.command.autoDefer };
  }
  const entry = built.commands.get(`${data.type}:${data.name}`);
  const own = entry && findLeaf(entry.command, data.options)?.autoDefer;
  return { entry, route: entry && entry.route + (own === undefined ? "" : own ? "1" : "0"), customId, autoDefer: own ?? entry?.command.autoDefer };
}

/** Command data of any command type, read field by field. */
interface CommandData {
  type?: number;
  name?: string;
  options?: APIApplicationCommandInteractionDataOption[];
  resolved?: APIInteractionDataResolved & { messages?: Record<string, APIMessage> };
  target_id?: string;
}

/**
 * Markup returned from a click (or from a modal opened by one) updates that message; `c.reply(..)`
 * and `c.ephemeral(..)` answer with a new one, as does anything answering a modal opened by a Command.
 */
function rerender(output: Output, interaction: Interaction): Output {
  return sourceMessage(interaction) && isNode(output) ? rerendered(output) : output;
}

function invokeCommand<E extends Env>(command: AnyCommand<E>, c: Context<E, APIApplicationCommandInteraction>) {
  const data = c.interaction.data as CommandData;
  switch (command.kind) {
    case "command":
    case "group": {
      const found = findLeaf(command, data.options);
      if (!found) throw new InvalidOptionsError(`No subcommand of "/${command.name}" matches the Interaction`);
      return found.leaf.handler(c as never, resolveOptions(found.leaf.options, found.options, data.resolved) as never);
    }
    case "user":
    case "message": {
      const id = data.target_id ?? "";
      const target = command.kind === "user" ? resolveUser(id, data.resolved) : data.resolved?.messages?.[id];
      if (!target) throw new InvalidOptionsError(`The Interaction for "${command.name}" has no target ${command.kind}`);
      return command.handler(c as never, target as never);
    }
    case "entryPoint":
      return command.handler(c as never);
  }
}

interface Leaf<E extends Env> {
  leaf: Command<E>;
  options: APIApplicationCommandInteractionDataBasicOption[] | undefined;
  /** The setting nearest to the subcommand, its own or a nested Group's; the top-level Command's is not one. */
  autoDefer?: AutoDeferSetting | undefined;
}

/** The Command with Options an Interaction addresses, itself or a Group's subcommand, with its raw Options. */
function findLeaf<E extends Env>(command: AnyCommand<E>, options: APIApplicationCommandInteractionDataOption[] | undefined): Leaf<E> | undefined {
  if (command.kind === "command") return { leaf: command, options: options as APIApplicationCommandInteractionDataBasicOption[] | undefined };
  if (command.kind !== "group") return undefined;
  // Names are unique within a Group, so what the name finds is what was invoked.
  const first = options?.[0] as { name: string; options?: APIApplicationCommandInteractionDataOption[] } | undefined;
  const sub = command.subcommands.find((s) => s.name === first?.name);
  const found = sub && findLeaf(sub, first?.options);
  return found && { ...found, autoDefer: found.autoDefer ?? sub.autoDefer };
}

async function autocomplete<E extends Env>(command: AnyCommand<E>, c: Context<E, APIApplicationCommandAutocompleteInteraction>): Promise<Output> {
  const found = findLeaf(command, c.interaction.data.options as APIApplicationCommandInteractionDataOption[]);
  const focused = found?.options?.find((o) => "focused" in o && o.focused);
  const handler = found && focused && found.leaf.options[focused.name]?.spec.autocomplete;
  if (!found || !focused || !handler || !("value" in focused)) return NO_CHOICES;

  const others: Record<string, string | number | boolean> = {};
  for (const o of found.options ?? []) if (o !== focused && "value" in o) others[o.name] = o.value;
  const results = await handler(c as never, String(focused.value), others);
  return { type: ResponseType.ApplicationCommandAutocompleteResult, data: { choices: suggestions(c, results) } };
}

/**
 * Discord rejects the whole answer for one bad Choice, and the user would see no suggestions
 * without knowing why: over-long names are cut, empty names and over-long values are dropped
 * (logged), and the first 25 are kept.
 */
function suggestions<E extends Env>(c: Context<E>, results: readonly (Choice | string | number)[]): Choice[] {
  const out: Choice[] = [];
  for (const r of results) {
    if (out.length === LIMITS.selectOptions) break;
    const { name, value } = typeof r === "object" ? r : { name: String(r), value: r };
    if (name === "" || (typeof value === "string" && (value === "" || value.length > LIMITS.optionText))) {
      c.log.warn({ msg: "Autocomplete Choice dropped: names and values need 1-100 characters", name: name.slice(0, 40) });
      continue;
    }
    out.push({ name: name.length > LIMITS.optionText ? `${name.slice(0, LIMITS.optionText - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : name, value });
  }
  return out;
}
