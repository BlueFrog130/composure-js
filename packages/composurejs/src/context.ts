import { type Entitlement, type Interaction, type Member, ResponseType, type User } from "./discord.ts";
import { EventContext, type EventContextInit } from "./events.ts";
import { deferredOutput, type DeferredOutput, Ephemeral, type EphemeralOutput, type Output, Reply } from "./response.ts";
import type { InteractionClient } from "./rest/interaction.ts";
import { hasPermissions } from "./permissions.ts";
import type { Env, MaybePromise, RegisteredEnv, VariablesOf } from "./types.ts";

export interface ContextInit<E extends Env, I extends Interaction> extends EventContextInit<E> {
  interaction: I;
  client: InteractionClient;
}

/** The `c` every handler receives. */
export class Context<E extends Env = RegisteredEnv, I extends Interaction = Interaction> extends EventContext<E> {
  /** The Interaction, typed by its kind. */
  readonly interaction: I;
  /** REST authorized by this Interaction's token: follow-ups and the original response. */
  readonly client: InteractionClient;
  readonly #vars: Record<string, unknown> = {};

  constructor(init: ContextInit<E, I>) {
    const { interaction, client, rest } = init;
    // A getter, read when `c.bot` is first used: dispatch has set the route by then.
    super({ ...init, rest: Object.defineProperty({ ...rest }, "route", { get: () => client.route }) });
    this.interaction = interaction;
    this.client = client;
  }

  /**
   * Answers now with a loading state (Discord allows 3 seconds), then edits in `work`'s result as
   * Background Work, bounded by the platform (about 30s on Workers). Whether the message is
   * ephemeral is decided here, because Discord fixes it on the deferred reply.
   */
  defer(work: (c: this) => MaybePromise<Output>, options: { ephemeral?: boolean } = {}): DeferredOutput {
    return deferredOutput({ kind: "message", ephemeral: options.ephemeral ?? false, run: async () => work(this) });
  }

  /**
   * For a component: acknowledges without changing its message, then edits that message with
   * `work`'s result. `c.reply(..)` and `c.ephemeral(..)` from `work` go out as a new message, and
   * returning nothing leaves everything as it is.
   */
  deferUpdate(work: (c: this) => MaybePromise<Output | void>): DeferredOutput {
    return deferredOutput({ kind: "update", ephemeral: false, run: async () => work(this) });
  }

  /** The Interaction's JSON as Discord sent it, including fields the Wire Types do not know. */
  get raw(): Readonly<Record<string, unknown>> {
    return this.interaction as unknown as Record<string, unknown>;
  }

  /** Who invoked the Interaction, in a guild or not. */
  get user(): User {
    const i = this.interaction as { member?: Member; user?: User };
    return (i.member?.user ?? i.user)!;
  }

  get member(): Member | undefined {
    return (this.interaction as { member?: Member }).member;
  }

  get guildId(): string | undefined {
    return this.interaction.guild_id;
  }

  get channelId(): string | undefined {
    return this.interaction.channel?.id ?? this.interaction.channel_id;
  }

  /** The invoking user's locale (not set on Ping). */
  get locale(): string | undefined {
    return (this.interaction as { locale?: string }).locale;
  }

  /**
   * Whether the invoking member has every one of `permissions` in this channel
   * (`c.can(Permission.BanMembers)`). False outside a server; Administrator has them all.
   */
  can(...permissions: bigint[]): boolean {
    return hasPermissions(this.member?.permissions, permissions);
  }

  /** Whether the bot has every one of `permissions` in this channel. Administrator has them all. */
  appCan(...permissions: bigint[]): boolean {
    return hasPermissions((this.interaction as { app_permissions?: string }).app_permissions, permissions);
  }

  get entitlements(): Entitlement[] {
    return this.interaction.entitlements ?? [];
  }

  /** Middleware Variables. */
  get var(): Readonly<VariablesOf<E>> {
    return this.#vars as VariablesOf<E>;
  }

  set<K extends keyof VariablesOf<E> & string>(key: K, value: VariablesOf<E>[K]): void {
    this.#vars[key] = value;
  }

  get<K extends keyof VariablesOf<E> & string>(key: K): VariablesOf<E>[K] {
    return this.#vars[key] as VariablesOf<E>[K];
  }

  /** Answers with `output`, visible only to the invoking user. */
  ephemeral(output: Output): EphemeralOutput {
    return Ephemeral(output);
  }

  /**
   * Answers by launching the app's Activity, for apps with Activities enabled: from a Command, a
   * click or a modal submit. Like a modal it must be the first answer, never one after a deferral.
   */
  launchActivity(): Output {
    return { type: ResponseType.LaunchActivity };
  }

  /** From a click: answers with a new message instead of updating the clicked one. */
  reply(output: Output): Output {
    return Reply(output);
  }
}
