// Interaction builders shaped like what Discord sends today.
import type {
  APIApplicationCommandAutocompleteInteraction,
  APIMessage,
  APIMessageApplicationCommandInteraction,
  APIMessageComponentInteraction,
  APIModalSubmitInteraction,
  APIPingInteraction,
  APIPrimaryEntryPointCommandInteraction,
  APIUserApplicationCommandInteraction,
} from "discord-api-types/v10";
import type { ChatInputInteraction, Interaction, Member, User } from "../discord.ts";
import { type Attachment, OptionType, type PartialChannel, type ResolvedMember, type Role } from "../options.ts";
import { ComponentType } from "../tags.ts";

export const TEST_APPLICATION_ID = "1052322265397739523";
export const TEST_GUILD_ID = "798662131062931547";
export const TEST_CHANNEL_ID = "300000000000000001";

export const testUser: User = {
  id: "100000000000000001",
  username: "alice",
  global_name: "Alice",
  discriminator: "0",
  avatar: null,
};

/** A full user from a partial one; unset fields get neutral defaults, never another user's. */
function toUser(user: WithId<User>): User {
  return { username: `user${user.id}`, global_name: null, discriminator: "0", avatar: null, ...user };
}

let nextId = 900000000000000000n;
const snowflake = () => String(nextId++);

/** Something that builds an Interaction; `answer` accepts it directly. */
export interface Buildable<I extends Interaction = Interaction> {
  build(): I;
}

type Data = Record<string, unknown>;
type WithId<T> = Partial<T> & { id: string };

const JOINED_AT = "2024-01-01T00:00:00.000Z";
const PERMISSIONS = "2248473465835073";

const permissionSet = (permissions: (bigint | string)[]) => String(permissions.reduce<bigint>((set, p) => set | BigInt(p), 0n));

/** Who invokes the Interaction and where; shared by every builder. */
abstract class InteractionBuilder<I extends Interaction> implements Buildable<I> {
  #user: User = testUser;
  #guildId: string | undefined = TEST_GUILD_ID;
  #member: Partial<Member> = {};
  #permissions: string | undefined;
  #locale = "en-US";
  #appPermissions = PERMISSIONS;

  protected abstract readonly type: number;
  protected abstract data(): Data | undefined;
  protected extra(): Data {
    return {};
  }

  protected get inGuildNow(): boolean {
    return this.#guildId !== undefined;
  }

  /** Invoked by `user` (default Alice). */
  by(user: WithId<User>): this {
    this.#user = toUser(user);
    return this;
  }

  /** In guild `guildId` (the default guild unless `inDm` was called), as a member with `member`'s fields. */
  inGuild(guildId: string = TEST_GUILD_ID, member: Partial<Member> = {}): this {
    this.#guildId = guildId;
    this.#member = member;
    return this;
  }

  /**
   * The member's permissions in the channel, for `c.can`: `.permissions(Permission.BanMembers)`.
   * Exactly these, none when empty; flags or Discord's decimal strings. Nothing in a DM.
   */
  permissions(...permissions: (bigint | string)[]): this {
    this.#permissions = permissionSet(permissions);
    return this;
  }

  /** The bot's permissions in the channel (`app_permissions`), for `c.appCan`; as `permissions` takes them. */
  appPermissions(...permissions: (bigint | string)[]): this {
    this.#appPermissions = permissionSet(permissions);
    return this;
  }

  /** In the bot's DM, so `user` is set instead of `member`. */
  inDm(): this {
    this.#guildId = undefined;
    return this;
  }

  locale(locale: string): this {
    this.#locale = locale;
    return this;
  }

  build(): I {
    const inGuild = this.inGuildNow;
    const who = inGuild
      ? {
          guild_id: this.#guildId,
          guild_locale: "en-US",
          member: {
            user: this.#user,
            roles: [],
            joined_at: JOINED_AT,
            deaf: false,
            mute: false,
            flags: 0,
            permissions: PERMISSIONS,
            ...this.#member,
            ...(this.#permissions !== undefined && { permissions: this.#permissions }),
          },
          context: 0,
        }
      : { user: this.#user, context: 1 };
    const data = this.data();
    return {
      id: snowflake(),
      application_id: TEST_APPLICATION_ID,
      type: this.type,
      ...(data && { data }),
      channel: { id: TEST_CHANNEL_ID, type: inGuild ? 0 : 1 },
      channel_id: TEST_CHANNEL_ID,
      token: "test-interaction-token",
      version: 1,
      app_permissions: this.#appPermissions,
      locale: this.#locale,
      entitlements: [],
      authorizing_integration_owners: { "0": TEST_GUILD_ID },
      attachment_size_limit: 10485760,
      ...who,
      ...this.extra(),
    } as unknown as I;
  }
}

// JSON as Discord sends it; the builders' parameters carry the types.
type Resolved = Record<"users" | "members" | "roles" | "channels" | "attachments" | "messages", Record<string, Data>>;

/** Shared by the Command builders: resolved data for Option values and targets. */
abstract class ResolvingBuilder<I extends Interaction> extends InteractionBuilder<I> {
  protected readonly resolved: Resolved = { users: {}, members: {}, roles: {}, channels: {}, attachments: {}, messages: {} };
  // Member data depends on where it is invoked, known only at build.
  protected resolvedUsers = new Map<string, [User, Partial<ResolvedMember> | undefined]>();

  protected resolveUser(user: WithId<User>, member?: Partial<ResolvedMember>): string {
    this.resolvedUsers.set(user.id, [toUser(user), member]);
    return user.id;
  }

  protected resolveRole(role: WithId<Role>): string {
    this.resolved.roles[role.id] = { name: "role", color: 0, hoist: false, position: 1, permissions: "0", managed: false, mentionable: true, flags: 0, ...role };
    return role.id;
  }

  protected resolveChannel(channel: WithId<PartialChannel>): string {
    this.resolved.channels[channel.id] = { type: 0, name: "general", permissions: PERMISSIONS, ...channel };
    return channel.id;
  }

  protected resolveAttachment(attachment: WithId<Attachment>): string {
    const url = `https://cdn.test/${attachment.id}`;
    this.resolved.attachments[attachment.id] = { filename: "file.txt", size: 1, url, proxy_url: url, ...attachment };
    return attachment.id;
  }

  protected resolvedData(): Data | undefined {
    for (const [id, [user, member]] of this.resolvedUsers) {
      this.resolved.users[id] = { ...user };
      if (this.inGuildNow) this.resolved.members[id] = { roles: [], joined_at: JOINED_AT, flags: 0, permissions: PERMISSIONS, ...member };
    }
    const nonEmpty = Object.entries(this.resolved).filter(([, map]) => Object.keys(map).length > 0);
    return nonEmpty.length > 0 ? Object.fromEntries(nonEmpty) : undefined;
  }
}

class ChatInputBuilder<I extends Interaction> extends ResolvingBuilder<I> {
  protected readonly type: number = 2;
  #path: string[] = [];
  protected readonly options: Data[] = [];

  constructor(readonly name: string) {
    super();
  }

  /** Addresses a subcommand: `.subcommand("ban")`, or `.subcommand("role", "add")` in a nested Group. */
  subcommand(...path: [string] | [string, string]): this {
    this.#path = path;
    return this;
  }

  /** A string, integer (whole number), number or boolean Option value. */
  option(name: string, value: string | number | boolean): this {
    const type = typeof value === "string" ? OptionType.String : typeof value === "boolean" ? OptionType.Boolean : Number.isInteger(value) ? OptionType.Integer : OptionType.Number;
    this.options.push({ name, type, value });
    return this;
  }

  /** A User Option; `member` adds member data when invoked in a guild. */
  user(name: string, user: WithId<User>, member?: Partial<ResolvedMember>): this {
    this.options.push({ name, type: OptionType.User, value: this.resolveUser(user, member) });
    return this;
  }

  channel(name: string, channel: WithId<PartialChannel>): this {
    this.options.push({ name, type: OptionType.Channel, value: this.resolveChannel(channel) });
    return this;
  }

  role(name: string, role: WithId<Role>): this {
    this.options.push({ name, type: OptionType.Role, value: this.resolveRole(role) });
    return this;
  }

  attachment(name: string, attachment: WithId<Attachment>): this {
    this.options.push({ name, type: OptionType.Attachment, value: this.resolveAttachment(attachment) });
    return this;
  }

  protected data(): Data {
    const [first, second] = this.#path;
    const leaf = this.options;
    const options =
      second !== undefined
        ? [{ type: OptionType.SubcommandGroup, name: first, options: [{ type: OptionType.Subcommand, name: second, options: leaf }] }]
        : first !== undefined
          ? [{ type: OptionType.Subcommand, name: first, options: leaf }]
          : leaf;
    const resolved = this.resolvedData();
    return { id: snowflake(), name: this.name, type: 1, ...(options.length > 0 && { options }), ...(resolved && { resolved }) };
  }
}

class AutocompleteBuilder extends ChatInputBuilder<APIApplicationCommandAutocompleteInteraction> {
  protected override readonly type: number = 4;

  /** The Option being typed into, with its partial input. */
  focused(name: string, input: string, type: number = OptionType.String): this {
    this.options.push({ name, type, value: input, focused: true });
    return this;
  }
}

class EntryPointBuilder extends InteractionBuilder<APIPrimaryEntryPointCommandInteraction> {
  protected readonly type = 2;

  constructor(readonly name: string) {
    super();
  }

  protected data(): Data {
    return { id: snowflake(), name: this.name, type: 4 };
  }
}

class UserCommandBuilder extends ResolvingBuilder<APIUserApplicationCommandInteraction> {
  protected readonly type = 2;
  #target: string;

  constructor(readonly name: string) {
    super();
    this.#target = this.resolveUser(testUser);
  }

  /** The clicked user (default Alice). */
  target(user: WithId<User>, member?: Partial<ResolvedMember>): this {
    this.resolvedUsers.clear();
    this.#target = this.resolveUser(user, member);
    return this;
  }

  protected data(): Data {
    return { id: snowflake(), name: this.name, type: 2, target_id: this.#target, resolved: this.resolvedData() };
  }
}

class MessageCommandBuilder extends ResolvingBuilder<APIMessageApplicationCommandInteraction> {
  protected readonly type = 2;
  #target = "";

  constructor(readonly name: string) {
    super();
    this.target({});
  }

  /** The clicked message (default: "hello" by Alice). */
  target(message: Partial<APIMessage>): this {
    const id = message.id ?? snowflake();
    this.resolved.messages = {
      [id]: {
        id,
        channel_id: TEST_CHANNEL_ID,
        author: testUser,
        content: "hello",
        timestamp: JOINED_AT,
        edited_timestamp: null,
        tts: false,
        mention_everyone: false,
        mentions: [],
        mention_roles: [],
        attachments: [],
        embeds: [],
        pinned: false,
        type: 0,
        ...message,
      },
    };
    this.#target = id;
    return this;
  }

  protected data(): Data {
    return { id: snowflake(), name: this.name, type: 3, target_id: this.#target, resolved: this.resolvedData() };
  }
}

/** Something chosen in a select: a string select's value, or an entity (its id alone gets neutral defaults). */
export type Chosen = string | WithId<User> | WithId<Role> | WithId<PartialChannel>;

class ComponentBuilder extends ResolvingBuilder<APIMessageComponentInteraction> {
  protected readonly type = 3;
  #values: string[] | undefined;
  #componentType: number | undefined;
  #message: Data = { components: [], flags: 0 };

  constructor(readonly customId: string) {
    super();
  }

  /**
   * What was chosen, making this a select (string select unless `componentType` says otherwise).
   * Entities are resolved as Discord sends them; in a mentionable select (7), one with a `name` is a role.
   */
  values(values: readonly Chosen[], componentType: number = ComponentType.StringSelect): this {
    this.#values = values.map((value) => {
      if (typeof value === "string" && componentType < ComponentType.UserSelect) return value;
      const entity = typeof value === "string" ? { id: value } : value;
      if (componentType === ComponentType.ChannelSelect) return this.resolveChannel(entity as WithId<PartialChannel>);
      return componentType === ComponentType.RoleSelect || (componentType === ComponentType.MentionableSelect && "name" in entity)
        ? this.resolveRole(entity as WithId<Role>)
        : this.resolveUser(entity as WithId<User>);
    });
    this.#componentType = componentType;
    return this;
  }

  /** The message the component is on (its `components` and `flags`). */
  onMessage(message: Data): this {
    this.#message = message;
    return this;
  }

  protected data(): Data {
    const resolved = this.resolvedData();
    return this.#values
      ? { custom_id: this.customId, component_type: this.#componentType, values: this.#values, ...(resolved && { resolved }) }
      : { custom_id: this.customId, component_type: ComponentType.Button };
  }

  protected override extra(): Data {
    return { message: { id: snowflake(), channel_id: TEST_CHANNEL_ID, type: 0, content: "", ...this.#message } };
  }
}

/** An input's name; a Form Field's `custom_id` adds how it decodes after "~". */
export const inputName = (customId: string): string => customId.split("~")[0]!;

/** A value submitted for one modal input. */
export type SubmittedValue = string | boolean | string[] | null;

class ModalSubmitBuilder extends ResolvingBuilder<APIModalSubmitInteraction> {
  protected readonly type = 5;
  readonly #inputs = new Map<string, Data>();
  /** The modal's own inputs, when it is known: what they submit keeps their type and `custom_id`. */
  readonly #shown = new Map<string, Data>();
  #message: Data | undefined;

  constructor(readonly customId: string) {
    super();
  }

  /** An input's value: a string for a text input or radio group, a boolean for a checkbox, a list for selects and checkbox groups. */
  field(customId: string, value: SubmittedValue): this {
    const component =
      typeof value === "boolean"
        ? { type: ComponentType.Checkbox, custom_id: customId, value }
        : Array.isArray(value)
          ? { type: ComponentType.StringSelect, custom_id: customId, values: value }
          : value === null
            ? { type: ComponentType.RadioGroup, custom_id: customId, value: null }
            : { type: ComponentType.TextInput, custom_id: customId, value };
    return this.#put(component);
  }

  /** @internal An input the modal shows, with `value`, or as Discord sends one the user did not touch. */
  input(shown: Data, value: SubmittedValue | undefined): this {
    const { type, custom_id, default_values = [], options = [] } = shown as { type: number; custom_id: string; default_values?: { id: string; type: string }[]; options?: Data[] };
    this.#shown.set(inputName(custom_id), { type, custom_id });
    const picked = [...options.filter((o) => o.default).map((o) => o.value as string), ...default_values.map(({ id }) => id)];
    switch (type) {
      case ComponentType.TextInput:
        return this.#put({ custom_id, value: value ?? shown.value ?? "" });
      case ComponentType.RadioGroup:
        return this.#put({ custom_id, value: value === undefined ? (picked[0] ?? null) : value });
      case ComponentType.Checkbox:
        return this.#put({ custom_id, value: value ?? shown.default ?? false });
    }
    const values = value === undefined ? picked : Array.isArray(value) ? value : value ? [String(value)] : [];
    for (const id of values) {
      const role = type === ComponentType.RoleSelect || default_values.some((d) => d.id === id && d.type === "role");
      if (role) this.resolveRole({ id });
      else if (type === ComponentType.UserSelect || type === ComponentType.MentionableSelect) this.resolveUser({ id });
      else if (type === ComponentType.ChannelSelect) this.resolveChannel({ id });
      else if (type === ComponentType.FileUpload) this.resolveAttachment({ id });
    }
    return this.#put({ custom_id, values });
  }

  #put(component: Data): this {
    const name = inputName(component.custom_id as string);
    this.#inputs.set(name, { type: ComponentType.Label, component: { ...component, ...this.#shown.get(name) } });
    return this;
  }

  /** Users chosen in a `<UserSelect>` (or a Form's `field.user`), resolved as Discord sends them. */
  users(customId: string, users: WithId<User>[]): this {
    return this.#put({ type: ComponentType.UserSelect, custom_id: customId, values: users.map((u) => this.resolveUser(u)) });
  }

  /** Roles chosen in a `<RoleSelect>` (or a Form's `field.role`), resolved as Discord sends them. */
  roles(customId: string, roles: WithId<Role>[]): this {
    return this.#put({ type: ComponentType.RoleSelect, custom_id: customId, values: roles.map((r) => this.resolveRole(r)) });
  }

  /** Files uploaded to a `<FileUpload>`. */
  files(customId: string, attachments: WithId<Attachment>[]): this {
    return this.#put({ type: ComponentType.FileUpload, custom_id: customId, values: attachments.map((a) => this.resolveAttachment(a)) });
  }

  /** Opened from a component on this message, so the submit can Update it. */
  onMessage(message: Data): this {
    this.#message = message;
    return this;
  }

  protected data(): Data {
    const resolved = this.resolvedData();
    return { custom_id: this.customId, components: [...this.#inputs.values()], ...(resolved && { resolved }) };
  }

  protected override extra(): Data {
    return this.#message ? { message: { id: snowflake(), channel_id: TEST_CHANNEL_ID, type: 0, content: "", ...this.#message } } : {};
  }
}

export function ping(): Buildable<APIPingInteraction> {
  return { build: () => ({ id: snowflake(), application_id: TEST_APPLICATION_ID, type: 1, token: "test-interaction-token", version: 1 }) as unknown as APIPingInteraction };
}

/** A chat input Command invocation of `/name`. */
export function chatInput(name: string): ChatInputBuilder<ChatInputInteraction> {
  return new ChatInputBuilder(name);
}

/** Autocomplete for `/name`; set the typed-into Option with `.focused(name, input)`. */
export function autocomplete(name: string): AutocompleteBuilder {
  return new AutocompleteBuilder(name);
}

/** A user context menu Command invocation; set the clicked user with `.target(user)`. */
export function userCommand(name: string): UserCommandBuilder {
  return new UserCommandBuilder(name);
}

/** A message context menu Command invocation; set the clicked message with `.target(message)`. */
export function messageCommand(name: string): MessageCommandBuilder {
  return new MessageCommandBuilder(name);
}

/** An invocation of the Entry Point, as Discord sends it when the app answers (`handler` is a function). */
export function entryPoint(name: string): EntryPointBuilder {
  return new EntryPointBuilder(name);
}

/** A click on a component with `customId`; `.values([..])` makes it a select. */
export function component(customId: string): ComponentBuilder {
  return new ComponentBuilder(customId);
}

/** A modal submit of the modal with `customId`; add inputs with `.field(id, value)`. */
export function modalSubmit(customId: string): ModalSubmitBuilder {
  return new ModalSubmitBuilder(customId);
}

export type { AutocompleteBuilder, ChatInputBuilder, ComponentBuilder, EntryPointBuilder, InteractionBuilder, MessageCommandBuilder, ModalSubmitBuilder, UserCommandBuilder };
