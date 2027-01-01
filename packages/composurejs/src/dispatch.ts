// Runs the Route or Inline Handler an Interaction addresses, inside its middleware.
import type {
  APIApplicationCommandAutocompleteInteraction,
  APIApplicationCommandInteractionDataBasicOption,
  APIApplicationCommandInteractionDataOption,
  APIApplicationCommandInteraction,
  APIInteractionDataResolved,
  APIMessage,
  APIMessageComponentInteraction,
  APIModalSubmitInteraction,
} from "discord-api-types/v10";
import type { Built } from "./app.ts";
import { FAIL, markRoute, splitRoute, unmarkRoute } from "./codec.ts";
import type { AnyCommand, AutoDeferSetting, Command, Group } from "./command.ts";
import type { Context } from "./context.ts";
import { type Interaction, type InteractionResponse, InteractionType, ResponseType } from "./discord.ts";
import { GENERIC_ERROR_MESSAGE } from "./error-renderer.ts";
import { InvalidOptionsError, UnknownCommandError } from "./errors.ts";
import { dispatchHandler } from "./handlers.ts";
import { isNode } from "./jsx/node.ts";
import { LIMITS } from "./jsx/render.ts";
import { runChain } from "./middleware.ts";
import { type Choice, OptionType, resolveOptions, resolveUser } from "./options.ts";
import { Ephemeral, type Output, rerendered, sourceMessage, unwrapReply } from "./response.ts";
import type { Env } from "./types.ts";

export const OUTDATED_MESSAGE = "This message is outdated.";

export const NO_CHOICES: InteractionResponse = { type: ResponseType.ApplicationCommandAutocompleteResult, data: { choices: [] } };

export function dispatch<E extends Env>(built: Built<E>, c: Context<E>): Promise<Output> {
  const interaction = c.interaction;
  switch (interaction.type) {
    case InteractionType.ApplicationCommand: {
      const entry = built.commands.get(`${interaction.data.type}:${interaction.data.name}`);
      if (!entry) {
        return runChain(built.middleware, c, () => {
          throw new UnknownCommandError(interaction.data.name);
        });
      }
      c.client.route = markRoute(entry.route, leafOf(entry.command, interaction.data as CommandData)?.autoDefer);
      return runChain(entry.chain, c, () => invokeCommand(entry.command, c as Context<E, APIApplicationCommandInteraction>));
    }
    case InteractionType.ApplicationCommandAutocomplete: {
      const entry = built.commands.get(`${interaction.data.type}:${interaction.data.name}`);
      return runChain(entry?.chain ?? built.middleware, c, () => (entry ? autocomplete(entry.command, c as Context<E, APIApplicationCommandAutocompleteInteraction>) : NO_CHOICES));
    }
    case InteractionType.MessageComponent:
    case InteractionType.ModalSubmit: {
      // A click runs the middleware of the Command that rendered the handler, its Owning Route
      // (ADR 0026); one that no longer exists gets the Fallback, never a shorter chain.
      const { route, entry, customId } = ownerOf(built, interaction);
      if (entry) c.client.route = route;
      return runChain(entry?.chain ?? built.middleware, c, async () => {
        const output = route !== undefined && !entry ? FAIL : await dispatchHandler(c, customId);
        if (output === FAIL) {
          // An unknown handler id or route, or captures that no longer decode: the Fallback (ADR 0015).
          c.log.debug({ msg: "Fallback" });
          return Ephemeral(OUTDATED_MESSAGE);
        }
        return rerender(output, interaction);
      });
    }
    default:
      // A kind this version does not know (ADR 0003): answer, never crash.
      c.log.warn({ msg: "Unknown interaction type" });
      return runChain(built.middleware, c, () => Ephemeral(GENERIC_ERROR_MESSAGE));
  }
}

/** The Owning Route a handler's `custom_id` names, the Command it belongs to if that still exists, and its Auto Defer setting. */
export function ownerOf<E extends Env>(built: Built<E>, interaction: APIMessageComponentInteraction | APIModalSubmitInteraction) {
  const { route, customId } = splitRoute((interaction.data as { custom_id?: string } | undefined)?.custom_id ?? "");
  const [key, autoDefer] = unmarkRoute(route ?? "");
  const entry = built.routes.get(key);
  return { route, entry, customId, autoDefer: autoDefer ?? entry?.command.autoDefer };
}

/** Command data of any command type, read field by field. */
export interface CommandData {
  options?: APIApplicationCommandInteractionDataOption[];
  resolved?: APIInteractionDataResolved & { messages?: Record<string, APIMessage> };
  target_id?: string;
}

/**
 * Markup returned from a click (or from a modal opened by one) updates that message; `c.reply(..)`
 * and `c.ephemeral(..)` answer with a new one, as does anything answering a modal opened by a Command.
 */
function rerender(output: Output, interaction: Interaction): Output {
  const [inner, reply] = unwrapReply(output);
  if (reply) return inner;
  return sourceMessage(interaction) && (isNode(output) || output instanceof Promise) ? rerendered(output) : output;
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
    case "user": {
      const target = data.target_id ? resolveUser(data.target_id, data.resolved) : undefined;
      if (!target) throw new InvalidOptionsError(`User Command "${command.name}" has no resolved target user`);
      return command.handler(c as never, target);
    }
    case "message": {
      const target = data.target_id ? data.resolved?.messages?.[data.target_id] : undefined;
      if (!target) throw new InvalidOptionsError(`Message Command "${command.name}" has no resolved target message`);
      return command.handler(c as never, target);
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

/** The subcommand a Group's Interaction addresses, if it is one. */
export function leafOf<E extends Env>(command: AnyCommand<E> | undefined, data: CommandData | undefined): Leaf<E> | undefined {
  return command?.kind === "group" ? findLeaf(command, data?.options) : undefined;
}

/** The Command a Group's Interaction addresses, with that Command's raw Options. */
function findLeaf<E extends Env>(command: Command<E> | Group<E>, options: APIApplicationCommandInteractionDataOption[] | undefined): Leaf<E> | undefined {
  if (command.kind === "command") return { leaf: command, options: options as APIApplicationCommandInteractionDataBasicOption[] | undefined };
  const first = options?.[0];
  const sub = first && command.subcommands.find((s) => s.name === first.name);
  if (!first || !sub) return undefined;
  if (first.type === OptionType.SubcommandGroup && sub.kind === "group") {
    const found = findLeaf(sub, first.options);
    return found && { ...found, autoDefer: found.autoDefer ?? sub.autoDefer };
  }
  if (first.type === OptionType.Subcommand && sub.kind === "command") return { leaf: sub, options: first.options, autoDefer: sub.autoDefer };
  return undefined;
}

async function autocomplete<E extends Env>(command: AnyCommand<E>, c: Context<E, APIApplicationCommandAutocompleteInteraction>): Promise<Output> {
  if (command.kind !== "command" && command.kind !== "group") return NO_CHOICES;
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
      c.log.warn({ msg: "Autocomplete Choice dropped: names and string values must be 1-100 characters", name: name.slice(0, 40) });
      continue;
    }
    out.push({ name: name.length > LIMITS.optionText ? `${name.slice(0, LIMITS.optionText - 1)}…` : name, value });
  }
  return out;
}
