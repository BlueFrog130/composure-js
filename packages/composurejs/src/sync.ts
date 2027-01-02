// Sync: make Discord's stored Command Definitions match an App's, at deploy time (composure-rs's
// composure_sync). Each target (global, or one guild) gets every Command whose Scope maps to it;
// targets with changes are overwritten with one bulk request each, the others are left alone.
import type { RESTPostAPIApplicationCommandsJSONBody } from "discord-api-types/v10";
import type { ScopedDefinition } from "./app.ts";
import type { LocaleMap } from "./options.ts";
import { APPLICATION_ID_VAR, TOKEN_VAR } from "./credentials.ts";
import { DiscordApiError } from "./errors.ts";
import { BotClient, type RestOptions } from "./rest/client.ts";
import { bulkOverwriteGlobalCommands, bulkOverwriteGuildCommands, getGlobalCommands, getGuildCommands } from "./rest/endpoints.ts";

export type Definition = RESTPostAPIApplicationCommandsJSONBody;

export { APPLICATION_ID_VAR, TOKEN_VAR };
export const SCOPE_VAR_PREFIX = "COMPOSURE_SCOPE_";

export interface SyncConfig {
  token: string;
  applicationId: string;
  /** Guild ids by Scope key (`dev` → `COMPOSURE_SCOPE_DEV`). */
  scopes: Record<string, string[]>;
  /** Send every Command to this one guild instead (`--guild`): a quick test of the whole bot. */
  guild?: string | undefined;
}

export class SyncError extends Error {
  override name = "SyncError";
}

const SNOWFLAKE = /^\d{17,20}$/;

/** Whether `id` can be a guild's. */
export const isGuildId = (id: string) => SNOWFLAKE.test(id);

/** `COMPOSURE_SCOPE_<NAME>`: the env var holding a Scope's guild ids. */
export const scopeKey = (scope: string) => scope.toUpperCase().replace(/-/g, "_");

/**
 * Reads `DISCORD_TOKEN`, `DISCORD_APPLICATION_ID` (default: the id a bot token starts with) and
 * `COMPOSURE_SCOPE_<NAME>=<guild id>[,<guild id>]`.
 */
export function configFromEnv(env: Record<string, string | undefined>): SyncConfig {
  const token = env[TOKEN_VAR];
  if (!token) throw new SyncError(`${TOKEN_VAR} is not set`);
  const applicationId = env[APPLICATION_ID_VAR] || idFromToken(token);
  if (!applicationId) throw new SyncError(`${APPLICATION_ID_VAR} is not set, and the token does not start with the application id`);
  const scopes: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(SCOPE_VAR_PREFIX) || !value) continue;
    const guilds = value
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean);
    for (const guild of guilds) if (!isGuildId(guild)) throw new SyncError(`${name}: "${guild}" is not a guild id`);
    scopes[name.slice(SCOPE_VAR_PREFIX.length)] = guilds;
  }
  return { token, applicationId, scopes };
}

/** A bot token's first segment is its user id (base64), which is the application id. */
function idFromToken(token: string): string | undefined {
  try {
    const id = atob(token.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"));
    return SNOWFLAKE.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The link that adds the application's bot and its Commands to a server: `guildId`'s when given, already chosen. */
export function installLink(applicationId: string, guildId?: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot+applications.commands${guildId ? `&guild_id=${guildId}` : ""}`;
}

export interface Target {
  /** Undefined for global. */
  guildId: string | undefined;
  label: string;
  commands: Definition[];
  /** What the plan tells the reader besides its changes. */
  notes?: string[];
}

/** `CommandType.PrimaryEntryPoint`. */
const ENTRY_POINT = 4;
const isEntryPoint = (d: Pick<Definition, "type">) => d.type === ENTRY_POINT;

/** What Discord takes: characters per Command, and Commands per target by type (slash, user, message, Entry Point). */
const MAX_LENGTH = 8000;
const MAX_COMMANDS: Record<number, number> = { 1: 100, 2: 15, 3: 15, 4: 1 };

const GLOBAL_ONLY = ["contexts", "integration_types", "dm_permission"] as const;

/** Guild Commands cannot carry the global-only install settings. */
function forGuild(definition: Definition): Definition {
  const copy: Record<string, unknown> = { ...definition };
  for (const key of GLOBAL_ONLY) delete copy[key];
  return copy as unknown as Definition;
}

/** What tells two Commands of one target apart. An app has one Entry Point, so another name renames it. */
const keyOf = (d: Definition) => (isEntryPoint(d) ? `${ENTRY_POINT}` : `${d.type ?? 1}:${d.name}`);

export function label(d: Pick<Definition, "name" | "type">): string {
  if (isEntryPoint(d)) return `${d.name} (Entry Point)`;
  return d.type === 2 ? `${d.name} (user)` : d.type === 3 ? `${d.name} (message)` : `/${d.name}`;
}

/**
 * Where each Command goes. Global plus every guild listed for any Scope, so a guild whose Commands
 * were all removed is cleared; guilds no Scope lists are never touched. The Entry Point is only
 * ever global, so `--guild` leaves it out, with a note.
 */
export function targets(definitions: readonly ScopedDefinition[], config: SyncConfig): Target[] {
  const out = new Map<string, Target>();
  const target = (guildId: string | undefined, scope?: string) => {
    const key = guildId ?? "global";
    let t = out.get(key);
    if (!t) out.set(key, (t = { guildId, label: guildId ? `guild ${guildId}${scope ? ` (${scope})` : ""}` : "global", commands: [] }));
    return t;
  };

  if (config.guild) {
    if (!isGuildId(config.guild)) throw new SyncError(`"${config.guild}" is not a guild id`);
    const t = target(config.guild);
    for (const { definition } of definitions) {
      if (isEntryPoint(definition)) (t.notes ??= []).push(`${label(definition)} is not sent to a guild: Entry Points are global`);
      else t.commands.push(forGuild(definition));
    }
  } else {
    target(undefined);
    for (const [scope, guilds] of Object.entries(config.scopes)) for (const g of guilds) target(g, scope.toLowerCase());
    for (const { scope, definition } of definitions) {
      if (scope === undefined) {
        target(undefined).commands.push(definition);
        continue;
      }
      const guilds = config.scopes[scopeKey(scope)];
      if (!guilds?.length) throw new SyncError(`${label(definition)} has scope "${scope}", but ${SCOPE_VAR_PREFIX}${scopeKey(scope)} lists no guilds`);
      for (const g of guilds) target(g, scope).commands.push(forGuild(definition));
    }
  }

  for (const t of out.values()) checkTarget(t);
  return [...out.values()];
}

/** Throws for what Discord would refuse of a target as a whole, which no Command can see on its own. */
function checkTarget({ label: where, commands }: Target): void {
  const seen = new Set<string>();
  const counts: Record<number, number> = {};
  for (const d of commands) {
    if (seen.has(keyOf(d))) throw new SyncError(`${label(d)} would be sent twice to ${where}`);
    seen.add(keyOf(d));
    const type = d.type ?? 1;
    const count = (counts[type] = (counts[type] ?? 0) + 1);
    const most = MAX_COMMANDS[type] ?? Infinity;
    if (count > most) throw new SyncError(`${label(d)} is Command ${count} of its type for ${where}; Discord takes ${most}. Group some as subcommands, or drop some`);
    const length = definitionLength(d);
    if (length > MAX_LENGTH) {
      throw new SyncError(
        `${label(d)} has ${length} characters of names, descriptions and choice values, each at its longest translation; the limit is ${MAX_LENGTH}. Shorten them, or suggest choices with autocomplete`,
      );
    }
  }
}

interface Counted {
  name?: string;
  description?: string;
  value?: unknown;
  name_localizations?: LocaleMap | null;
  description_localizations?: LocaleMap | null;
  options?: readonly Counted[];
  choices?: readonly Counted[] | null;
}

/** The characters Discord counts in a definition: every name, description and Choice value, each at its longest translation. */
function definitionLength(d: object): number {
  const { name = "", description = "", value, name_localizations, description_localizations, options = [], choices } = d as Counted;
  const longest = (text: string, locales?: LocaleMap | null) => Math.max(text.length, ...Object.values(locales ?? {}).map((l) => l.length));
  let length = longest(name, name_localizations) + longest(description, description_localizations) + (typeof value === "string" ? value.length : 0);
  for (const child of [...options, ...(choices ?? [])]) length += definitionLength(child);
  return length;
}

export type ChangeKind = "create" | "update" | "delete";
export interface Change {
  kind: ChangeKind;
  label: string;
}

export interface TargetPlan extends Target {
  changes: Change[];
  unchanged: number;
  notes: string[];
}

export interface SyncPlan {
  targets: TargetPlan[];
}

export const hasChanges = (plan: SyncPlan) => plan.targets.some((t) => t.changes.length > 0);

export function counts(plan: SyncPlan): Record<ChangeKind, number> {
  const out = { create: 0, update: 0, delete: 0 };
  for (const t of plan.targets) for (const c of t.changes) out[c.kind]++;
  return out;
}

/**
 * Compares a target's Commands with what Discord stores, by name and type. A stored Entry Point the
 * App does not define is added to `commands` as it is: Discord creates one itself when Activities
 * are enabled, and rejects a bulk overwrite that leaves it out (ADR 0040).
 */
export function planTarget(target: Target, current: readonly Definition[]): TargetPlan {
  const existing = new Map(current.map((d) => [keyOf(d), d]));
  const changes: Change[] = [];
  const commands: Definition[] = [];
  const notes = [...(target.notes ?? [])];
  let unchanged = 0;
  for (const d of target.commands) {
    const now = existing.get(keyOf(d));
    existing.delete(keyOf(d));
    if (!now) changes.push({ kind: "create", label: label(d) });
    else if (!same(d, now)) changes.push({ kind: "update", label: d.name === now.name ? label(d) : `${now.name} → ${label(d)}` });
    else unchanged++;
    if (now) notes.push(...unsetLimits(d, now));
    // By its id, a renamed Entry Point is the stored one, not a second one.
    commands.push(now && isEntryPoint(d) ? { ...d, ...idOf(now) } : d);
  }
  for (const d of existing.values()) {
    if (isEntryPoint(d)) {
      commands.push(storedEntryPoint(d));
      notes.push(`${label(d)} is kept: the App defines no Entry Point`);
    } else changes.push({ kind: "delete", label: label(d) });
  }
  return { ...target, commands, changes, unchanged, notes };
}

/** A stored Command's id, which Discord's spec accepts in a bulk overwrite but discord-api-types does not list. */
const idOf = (stored: Definition) => ({ id: (stored as { id?: string }).id });

/** A stored Entry Point as the bulk overwrite takes it back: no read-only fields, no defaults. */
function storedEntryPoint(stored: Definition): Definition {
  const out = normalize(definitionOf(stored)) as Record<string, unknown>;
  // `contexts` replaced it; Discord returns both.
  if (out.contexts) delete out.dm_permission;
  return { ...idOf(stored), ...out } as unknown as Definition;
}

/** Discord's `contexts` and `integration_types` by value, in the words the code sets them with. */
const CONTEXT_NAMES = ["guild", "botDm", "privateChannel"];
const INTEGRATION_NAMES = ["guildInstall", "userInstall"];

/**
 * Limits Discord holds that the code does not set (any more). Comparing skips them, because
 * Discord fills unset ones in, so a limit removed from the code would otherwise stay unseen. Only
 * values Discord would not have filled in are noted: fewer than every context, or no server install.
 */
function unsetLimits(desired: Definition, stored: Definition): string[] {
  const { contexts, integration_types } = stored as { contexts?: number[] | null; integration_types?: number[] | null };
  const notes: string[] = [];
  const note = (setting: string, values: number[], names: string[]) =>
    notes.push(`${label(desired)} is limited to ${setting} ${values.map((v) => names[v] ?? v).join(", ")} on Discord, but the code does not set ${setting}`);
  if (!("contexts" in desired) && contexts && contexts.length < CONTEXT_NAMES.length) note("contexts", contexts, CONTEXT_NAMES);
  if (!("integration_types" in desired) && integration_types?.length && !integration_types.includes(0)) note("integrationTypes", integration_types, INTEGRATION_NAMES);
  return notes;
}

/** The fields of a stored Command that make up its Definition; the rest (ids, version, fields Discord adds later) is never compared. */
const DEFINITION_KEYS = [
  "type",
  "name",
  "name_localizations",
  "description",
  "description_localizations",
  "options",
  "default_member_permissions",
  "dm_permission",
  "contexts",
  "integration_types",
  "nsfw",
  "handler",
] as const;

function definitionOf(stored: Definition): Record<string, unknown> {
  const from = stored as unknown as Record<string, unknown>;
  return Object.fromEntries(DEFINITION_KEYS.filter((key) => key in from).map((key) => [key, from[key]]));
}

/**
 * Equal once Discord's filled-in defaults are ignored. `contexts` and `integration_types` are only
 * compared when the Definition sets them, since Discord defaults them from app settings.
 * `dm_permission` never is: it is deprecated, and Discord derives it from `contexts`.
 */
export function same(desired: Definition, current: Definition): boolean {
  const want = normalize(desired) as Record<string, unknown>;
  const have = normalize(definitionOf(current)) as Record<string, unknown>;
  for (const key of ["contexts", "integration_types"]) if (!(key in want)) delete have[key];
  delete want.dm_permission;
  delete have.dm_permission;
  return JSON.stringify(sortKeys(want)) === JSON.stringify(sortKeys(have));
}

/** Lists whose order means nothing, and which Discord may return in another one. */
const SETS = new Set(["contexts", "integration_types", "channel_types"]);

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) if (!isDefault(key, v)) out[key] = SETS.has(key) && Array.isArray(v) ? [...new Set(v as number[])].sort() : normalize(v);
  return out;
}

function isDefault(key: string, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if ((key === "required" || key === "nsfw" || key === "autocomplete") && value === false) return true;
  if (key === "dm_permission" && value === true) return true;
  if (key === "description" && value === "") return true;
  if ((key === "options" || key === "choices" || key === "channel_types") && Array.isArray(value) && value.length === 0) return true;
  if ((key === "name_localizations" || key === "description_localizations") && typeof value === "object" && Object.keys(value).length === 0) return true;
  return key === "type" && value === 1;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, sortKeys(v)]),
  );
}

/** Sync waits out rate limits of up to a minute; it runs at deploy time, not in a request. */
const syncRest = (config: SyncConfig, rest: RestOptions) => new BotClient(config.token, { maxRateLimitWait: 60_000, ...rest });

/** Discord's Missing Access, for a guild's Commands: the bot is not there, or came without `applications.commands`. */
const MISSING_ACCESS = 50001;

/** A target's request; Missing Access becomes an error that says how to fix it. */
async function asking<T>(config: SyncConfig, guildId: string | undefined, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (!guildId || !(error instanceof DiscordApiError && error.code === MISSING_ACCESS)) throw error;
    throw new SyncError(`The bot is not in server ${guildId}, or may not add Commands there (Discord: Missing Access). Add it: ${installLink(config.applicationId, guildId)}`);
  }
}

/** Fetches what Discord stores for every target and compares. */
export async function plan(definitions: readonly ScopedDefinition[], config: SyncConfig, rest: RestOptions = {}): Promise<SyncPlan> {
  const client = syncRest(config, rest);
  const planned = await Promise.all(
    targets(definitions, config).map(async (t) => {
      const query = { with_localizations: true };
      const stored = t.guildId ? getGuildCommands(client, config.applicationId, t.guildId, query) : getGlobalCommands(client, config.applicationId, query);
      const current = await asking(config, t.guildId, stored);
      return planTarget(t, (current ?? []) as Definition[]);
    }),
  );
  return { targets: planned };
}

/** Overwrites each target with changes, in one bulk request each. */
export async function apply(plan: SyncPlan, config: SyncConfig, rest: RestOptions = {}): Promise<void> {
  const client = syncRest(config, rest);
  for (const t of plan.targets) {
    if (t.changes.length === 0) continue;
    const body = t.commands as never;
    if (t.guildId) await asking(config, t.guildId, bulkOverwriteGuildCommands(client, config.applicationId, t.guildId, body));
    else await bulkOverwriteGlobalCommands(client, config.applicationId, body);
  }
}

/** How a plan is drawn: plain by default; the CLI colors it. */
export type PlanStyle = (part: ChangeKind | "target" | "dim", text: string) => string;
const plain: PlanStyle = (_, text) => text;

/** One line for the totals: "2 to create, 1 to update, 1 to delete". */
export function summary(plan: SyncPlan): string {
  const n = counts(plan);
  return hasChanges(plan) ? `${n.create} to create, ${n.update} to update, ${n.delete} to delete` : "Discord is up to date";
}

/** The plan as text: one line per change or note, grouped by target, then the totals. */
export function formatPlan(plan: SyncPlan, style: PlanStyle = plain): string {
  const sign = { create: "+", update: "~", delete: "-" };
  const lines: string[] = [];
  for (const t of plan.targets) {
    const tail = t.unchanged > 0 ? style("dim", ` (${t.unchanged} unchanged)`) : "";
    lines.push(`${style("target", t.label)}:${t.changes.length === 0 ? ` ${style("dim", "up to date")}` : ""}${tail}`);
    for (const c of t.changes) lines.push(`  ${style(c.kind, `${sign[c.kind]} ${c.label}`)}`);
    for (const note of t.notes) lines.push(`  note: ${note}`);
  }
  lines.push(summary(plan));
  return lines.join("\n");
}
