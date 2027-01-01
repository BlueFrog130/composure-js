// Auto Defer (ADR 0027), and delivering an answer once its Interaction has been deferred (ADR 0007).
import type { Built } from "./app.ts";
import { splitRoute } from "./codec.ts";
import type { AutoDeferSetting } from "./command.ts";
import { type Context, ROUTE } from "./context.ts";
import { type Interaction, InteractionType, MessageFlags, ResponseType } from "./discord.ts";
import { type CommandData, findLeaf } from "./dispatch.ts";
import { errorOutput } from "./error-renderer.ts";
import { ResponseError } from "./errors.ts";
import { serializeError } from "./log.ts";
import { type Answer, type Deferred, Ephemeral, isDeferred, unwrapEphemeral } from "./response.ts";
import { messageBody, toMessageBody } from "./rest/message.ts";
import type { Env } from "./types.ts";

/** What an Auto Defer sends: a loading reply (type 5, maybe ephemeral) or an acknowledged update (type 6). */
export interface Sent {
  kind: "message" | "update";
  ephemeral: boolean;
}

export const TIMED_OUT = Symbol("composurejs.timedOut");
const AUTO_DEFER_PUBLIC = 'A public Auto Defer was answered ephemerally; set autoDefer: "ephemeral" on the Command';

export async function raceTimer<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => (timer = setTimeout(resolve, ms, TIMED_OUT)));
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether this Interaction gets Auto Defer, how long to wait, and what deferring sends (ADR 0027).
 * Commands, clicks and modal submits; never Ping or autocomplete, which cannot be deferred.
 */
export function autoDeferOf<E extends Env>(built: Built<E>, interaction: Interaction, receivedAt: number): { wait: number; sent: Sent } | undefined {
  if (built.autoDeferAfter === undefined) return undefined;
  let setting: AutoDeferSetting | undefined;
  let kind: Sent["kind"];
  switch (interaction.type) {
    case InteractionType.ApplicationCommand: {
      const command = built.commands.get(`${interaction.data.type}:${interaction.data.name}`)?.command;
      const leaf = command?.kind === "group" ? findLeaf(command, (interaction.data as CommandData).options)?.leaf : undefined;
      setting = leaf?.autoDefer ?? command?.autoDefer;
      kind = "message";
      break;
    }
    case InteractionType.MessageComponent:
    case InteractionType.ModalSubmit: {
      const { route } = splitRoute(interaction.data.custom_id);
      setting = route === undefined ? undefined : built.routes.get(route)?.command.autoDefer;
      kind = interaction.type === InteractionType.MessageComponent || ("message" in interaction && interaction.message !== undefined) ? "update" : "message";
      break;
    }
    default:
      return undefined;
  }
  if (setting === false) return undefined;
  return { wait: Math.max(0, built.autoDeferAfter - (Date.now() - receivedAt)), sent: { kind, ephemeral: kind === "message" && setting === "ephemeral" } };
}

/** Delivers an answer rendered after its Interaction was deferred: edits the original, or follows up. */
export async function deliver<E extends Env>(c: Context<E>, answer: Answer, sent: Sent): Promise<void> {
  const { response, files } = answer;
  const data: Record<string, unknown> = { ...(response as { data?: Record<string, unknown> }).data };
  const flags = (data.flags as number | undefined) ?? 0;
  switch (response.type) {
    case ResponseType.ChannelMessageWithSource: {
      const ephemeral = (flags & MessageFlags.Ephemeral) !== 0;
      // A new message from a click (c.reply): the clicked message stays as it is.
      if (sent.kind === "update") return void (await c.client.followup(messageBody(data, files)));
      if (ephemeral && !sent.ephemeral) {
        // Discord fixed the loading reply as public; a private answer replaces it.
        c.log.warn({ msg: AUTO_DEFER_PUBLIC });
        await c.client.deleteOriginal();
        return void (await c.client.followup(messageBody(data, files)));
      }
      // Edits cannot change ephemerality: the loading reply already fixed it.
      const kept = flags & ~MessageFlags.Ephemeral;
      if (kept) data.flags = kept;
      else delete data.flags;
      return void (await c.client.editOriginal(messageBody(data, files)));
    }
    case ResponseType.UpdateMessage:
      return void (await c.client.editOriginal(messageBody(data, files)));
    case ResponseType.Modal:
      throw new ResponseError("A modal cannot open after Auto Defer deferred the Interaction: open it before other slow work, or set autoDefer: false");
  }
  throw new ResponseError(`An answer of type ${response.type} cannot follow Auto Defer`);
}

/** The Error Renderer's output for work that failed after deferring: edits the loading reply, else an ephemeral follow-up. */
export async function reportFailure<E extends Env>(built: Built<E>, c: Context<E>, error: unknown, sent: Sent): Promise<void> {
  try {
    const [output] = unwrapEphemeral(await errorOutput(built, error, c));
    if (sent.kind === "update") await c.client.followup(Ephemeral(output));
    else await c.client.editOriginal(await toMessageBody(output as never, { route: c[ROUTE] }));
  } catch (reportError) {
    c.log.error({ msg: "Reporting failed deferred work failed", error: serializeError(reportError) });
  }
}

/**
 * Background Work of a Deferred Response: run the work, then edit the original (the deferred
 * reply, or the component's message for deferUpdate). On failure the Error Renderer's output
 * edits the original, or for deferUpdate goes out as an ephemeral follow-up, so the component's
 * message keeps its state (composure-rs ADR 0006). `sent` is what Discord was answered with, which
 * differs from what the work asked for when Auto Defer answered first (ADR 0027).
 */
export async function runDeferred<E extends Env>(built: Built<E>, c: Context<E>, deferred: Deferred, sent: Sent = deferred): Promise<void> {
  try {
    const [output, ephemeral] = unwrapEphemeral(await deferred.run());
    if (ephemeral && !deferred.ephemeral) {
      throw new ResponseError("Ephemerality is decided when deferring, as Discord fixes it then: c.defer(work, { ephemeral: true })");
    }
    if (isDeferred(output)) throw new ResponseError("Deferred work cannot defer again");
    const body = await toMessageBody(output, { route: c[ROUTE] });
    if (sent.kind === "update" && deferred.kind === "message") {
      // c.defer from a click after Auto Defer acknowledged it as an update: the answer is a new message.
      await c.client.followup(
        deferred.ephemeral ? messageBody({ ...body.json, flags: ((body.json.flags as number | undefined) ?? 0) | MessageFlags.Ephemeral }, body.files) : body,
      );
    } else if (deferred.ephemeral && !sent.ephemeral && sent.kind === "message") {
      c.log.warn({ msg: AUTO_DEFER_PUBLIC });
      await c.client.deleteOriginal();
      await c.client.followup(messageBody({ ...body.json, flags: ((body.json.flags as number | undefined) ?? 0) | MessageFlags.Ephemeral }, body.files));
    } else await c.client.editOriginal(body);
  } catch (error) {
    await reportFailure(built, c, error, sent);
  }
}
