import { describe, expect, test } from "vitest";
import { App, command, entryPoint, group, messageCommand, option, type ScopedDefinition } from "composurejs";
import { MockTransport } from "composurejs/testing";
import { apply, configFromEnv, counts, formatPlan, hasChanges, installLink, plan, same, type SyncConfig, SyncError, targets } from "composurejs/sync";

const APP_ID = "1052322265397739523";
const DEV_GUILD = "798662131062931547";
const OTHER_GUILD = "798662131062931548";

const ping = command({ name: "ping", description: "Pong", handler: () => "pong" });
const debug = command({ name: "debug", description: "Debug", scope: "dev", contexts: ["guild"], handler: () => "d" });
const cookie = command({ name: "cookie", description: "Cookie", options: { user: option.user("Who") }, contexts: ["guild", "botDm"], handler: () => "c" });
const quote = messageCommand({ name: "Quote", handler: () => "q" });
const defs = (...cmds: Parameters<App["command"]>[0][]): ScopedDefinition[] => cmds.reduce((app, c) => app.command(c), new App()).definitions();

const config = (scopes: Record<string, string[]> = {}): SyncConfig => ({ token: "t", applicationId: APP_ID, scopes });

/** What Discord returns for a stored Command: our definition plus its defaults and ids. */
const stored = (definition: object) => ({
  id: "1",
  application_id: APP_ID,
  version: "1",
  type: 1,
  default_member_permissions: null,
  nsfw: false,
  dm_permission: true,
  description_localizations: null,
  name_localizations: null,
  integration_types: [0],
  contexts: [0, 1, 2],
  ...definition,
});

describe("configFromEnv", () => {
  test("reads the token, application id and scopes", () => {
    expect(configFromEnv({ DISCORD_TOKEN: "t", DISCORD_APPLICATION_ID: APP_ID, COMPOSURE_SCOPE_DEV: `${DEV_GUILD}, ${OTHER_GUILD}`, COMPOSURE_SCOPE_EMPTY: "" })).toEqual({
      token: "t",
      applicationId: APP_ID,
      scopes: { DEV: [DEV_GUILD, OTHER_GUILD] },
    });
  });

  test("takes the application id from a bot token when unset", () => {
    const token = `${btoa(APP_ID).replace(/=+$/, "")}.Gx1234.secret`;
    expect(configFromEnv({ DISCORD_TOKEN: token }).applicationId).toBe(APP_ID);
  });

  test("names what is missing or malformed", () => {
    expect(() => configFromEnv({})).toThrow("DISCORD_TOKEN is not set");
    expect(() => configFromEnv({ DISCORD_TOKEN: "not-a-bot-token" })).toThrow("DISCORD_APPLICATION_ID is not set");
    expect(() => configFromEnv({ DISCORD_TOKEN: "t", DISCORD_APPLICATION_ID: APP_ID, COMPOSURE_SCOPE_DEV: "abc" })).toThrow('COMPOSURE_SCOPE_DEV: "abc" is not a guild id');
  });
});

describe("targets", () => {
  test("global gets unscoped Commands; each Scope's guilds get theirs, without global-only settings", () => {
    const out = targets(defs(ping, debug, quote), config({ DEV: [DEV_GUILD] }));
    expect(out.map((t) => [t.label, t.commands.map((c) => c.name)])).toEqual([
      ["global", ["ping", "Quote"]],
      [`guild ${DEV_GUILD} (dev)`, ["debug"]],
    ]);
    expect(out[1]!.commands[0]).not.toHaveProperty("contexts");
  });

  test("every listed guild is a target, so removing its last Command clears it", () => {
    expect(targets(defs(ping), config({ DEV: [DEV_GUILD] })).map((t) => [t.label, t.commands.length])).toEqual([
      ["global", 1],
      [`guild ${DEV_GUILD} (dev)`, 0],
    ]);
  });

  test("--guild sends everything to one guild", () => {
    expect(targets(defs(ping, debug, cookie), { ...config(), guild: OTHER_GUILD }).map((t) => [t.label, t.commands.map((c) => c.name)])).toEqual([
      [`guild ${OTHER_GUILD}`, ["ping", "debug", "cookie"]],
    ]);
  });

  test("a guild that is not a guild id is an error, before any request", () => {
    expect(() => targets(defs(ping), { ...config(), guild: "my-server" })).toThrow(new SyncError('"my-server" is not a guild id'));
  });

  test("a Scope without guilds is an error naming the env var", () => {
    expect(() => targets(defs(debug), config())).toThrow(new SyncError('/debug has scope "dev", but COMPOSURE_SCOPE_DEV lists no guilds'));
  });
});

describe("plan", () => {
  test("compares with Discord's stored Commands, ignoring its defaults", async () => {
    const transport = new MockTransport()
      .reply(200, [stored(ping.definition()), stored({ ...cookie.definition(), description: "Old description" }), stored({ name: "gone", description: "Removed from code" })])
      .reply(200, []);
    const result = await plan(defs(ping, cookie, quote, debug), config({ DEV: [DEV_GUILD] }), { transport: transport.fetch });
    expect(transport.requests.map((r) => [r.method, r.path])).toEqual([
      ["GET", `/applications/${APP_ID}/commands?with_localizations=true`],
      ["GET", `/applications/${APP_ID}/guilds/${DEV_GUILD}/commands?with_localizations=true`],
    ]);
    expect(transport.requests[0]!.headers.get("authorization")).toBe("Bot t");
    expect(result.targets.map((t) => [t.label, t.changes, t.unchanged])).toEqual([
      [
        "global",
        [
          { kind: "update", label: "/cookie" },
          { kind: "create", label: "Quote (message)" },
          { kind: "delete", label: "/gone" },
        ],
        1,
      ],
      [`guild ${DEV_GUILD} (dev)`, [{ kind: "create", label: "/debug" }], 0],
    ]);
    expect(counts(result)).toEqual({ create: 2, update: 1, delete: 1 });
    expect(formatPlan(result)).toBe(
      ["global: (1 unchanged)", "  ~ /cookie", "  + Quote (message)", "  - /gone", `guild ${DEV_GUILD} (dev):`, "  + /debug", "2 to create, 1 to update, 1 to delete"].join("\n"),
    );
  });

  test("contexts and integration types are compared only when the Command sets them", () => {
    expect(same(ping.definition(), stored(ping.definition()) as never)).toBe(true);
    expect(same(cookie.definition(), stored({ ...cookie.definition(), contexts: [0, 1, 2] }) as never)).toBe(false);
    expect(same(cookie.definition(), stored({ ...cookie.definition(), contexts: [0, 1] }) as never)).toBe(true);
    const admin = group({
      name: "admin",
      description: "A",
      subcommands: [command({ name: "ban", description: "B", options: { n: option.integer("N", { min: 1 }) }, handler: () => "x" })],
    });
    // Discord returns 1.0 bounds and explicit defaults like autocomplete: false.
    const fromDiscord = JSON.parse(JSON.stringify(admin.definition()).replace('"min_value":1', '"min_value":1.0,"autocomplete":false'));
    expect(same(admin.definition(), stored(fromDiscord) as never)).toBe(true);
  });

  test("an up-to-date App plans nothing", async () => {
    const transport = new MockTransport().reply(200, [stored(ping.definition())]);
    const result = await plan(defs(ping), config(), { transport: transport.fetch });
    expect(hasChanges(result)).toBe(false);
    expect(formatPlan(result)).toBe("global: up to date (1 unchanged)\nDiscord is up to date");
  });
});

describe("a second Sync against Discord's stored values plans nothing", () => {
  const pick = command({
    name: "pick",
    description: "Pick",
    contexts: ["privateChannel", "guild"],
    integrationTypes: ["userInstall", "guildInstall"],
    options: { where: option.channel("Where", { types: [5, 0] }) },
    handler: () => "p",
  });

  test("lists that are sets are compared as sets, and dm_permission not at all", () => {
    const definition = pick.definition() as unknown as { options: object[] };
    expect(definition.options).toMatchObject([{ channel_types: [5, 0] }]);
    const discord = stored({ ...definition, contexts: [0, 2], integration_types: [0, 1], dm_permission: false, options: [{ ...definition.options[0], channel_types: [0, 5] }] });
    expect(same(pick.definition(), discord as never)).toBe(true);
    expect(same({ ...ping.definition(), dm_permission: false } as never, stored(ping.definition()) as never)).toBe(true);
    expect(same(pick.definition(), { ...discord, contexts: [0, 1] } as never)).toBe(false);
  });

  test("a field Discord adds later is no change", () => {
    expect(same(ping.definition(), stored({ ...ping.definition(), something_new: true }) as never)).toBe(true);
  });

  test("the order of Options and Choices still counts", () => {
    const of = (...choices: string[]) =>
      command({ name: "c", description: "C", options: { o: option.string("O").choices(choices.map((v) => ({ name: v, value: v }))) }, handler: () => "c" }).definition();
    expect(same(of("a", "b"), stored(of("b", "a")) as never)).toBe(false);
  });

  test("notes contexts and integration types the code no longer sets, without planning a change", async () => {
    const reply = [stored({ ...ping.definition(), contexts: [0, 1] }), stored({ ...quote.definition(), integration_types: [1] }), stored(cookie.definition())];
    const result = await plan(defs(ping, quote, cookie), config(), { transport: new MockTransport().reply(200, reply).fetch });
    expect(hasChanges(result)).toBe(false);
    expect(formatPlan(result)).toBe(
      [
        "global: up to date (3 unchanged)",
        "  note: /ping is limited to contexts guild, botDm on Discord, but the code does not set contexts",
        "  note: Quote (message) is limited to integrationTypes userInstall on Discord, but the code does not set integrationTypes",
        "Discord is up to date",
      ].join("\n"),
    );
  });
});

describe("the Entry Point", () => {
  const launch = entryPoint({ name: "Launch", handler: "discord" });
  /** What Discord creates by itself when Activities are enabled. */
  const automatic = stored({ id: "77", type: 4, name: "Launch", description: "", handler: 2, contexts: null, name_localized: "Launch" });
  const sync = async (cmds: Parameters<App["command"]>[0][], current: object[], cfg = config()) => {
    const transport = new MockTransport().reply(200, current).reply(200, []);
    const result = await plan(defs(...cmds), cfg, { transport: transport.fetch });
    await apply(result, cfg, { transport: transport.fetch });
    return { result, body: transport.requests.find((r) => r.method === "PUT")?.json };
  };

  test("one the App does not define is kept: never deleted, and sent back with the others", async () => {
    const alone = await sync([ping], [stored(ping.definition()), automatic]);
    expect(hasChanges(alone.result)).toBe(false);
    expect(formatPlan(alone.result)).toBe(
      ["global: up to date (1 unchanged)", "  note: Launch (Entry Point) is kept: the App defines no Entry Point", "Discord is up to date"].join("\n"),
    );
    expect(alone.body).toBeUndefined();

    const withChange = await sync([ping], [automatic]);
    expect(counts(withChange.result)).toEqual({ create: 1, update: 0, delete: 0 });
    expect(withChange.body).toEqual([
      { type: 1, name: "ping", description: "Pong" },
      { id: "77", type: 4, name: "Launch", handler: 2, integration_types: [0] },
    ]);
  });

  test("one the App defines is compared, and replaces the stored one whatever its name", async () => {
    expect(hasChanges((await sync([launch], [automatic])).result)).toBe(false);
    const renamed = await sync([entryPoint({ name: "Play", handler: (c) => c.launchActivity() })], [automatic]);
    expect(renamed.result.targets[0]!.changes).toEqual([{ kind: "update", label: "Launch → Play (Entry Point)" }]);
    expect(renamed.body).toEqual([{ id: "77", type: 4, name: "Play", handler: 1 }]);
    const created = await sync([launch], []);
    expect(created.result.targets[0]!.changes).toEqual([{ kind: "create", label: "Launch (Entry Point)" }]);
    expect(created.body).toEqual([{ type: 4, name: "Launch", handler: 2 }]);
  });

  test("is not sent to a guild, and the plan says so", async () => {
    const { result, body } = await sync([ping, launch], [], { ...config(), guild: DEV_GUILD });
    expect(body).toEqual([{ type: 1, name: "ping", description: "Pong" }]);
    expect(formatPlan(result)).toContain("  note: Launch (Entry Point) is not sent to a guild: Entry Points are global");
  });
});

describe("apply", () => {
  test("overwrites only the targets with changes, in one bulk request each", async () => {
    const transport = new MockTransport().reply(200, [stored(ping.definition())]).reply(200, []);
    const cfg = config({ DEV: [DEV_GUILD] });
    const result = await plan(defs(ping, debug), cfg, { transport: transport.fetch });
    await apply(result, cfg, { transport: transport.fetch });
    const puts = transport.requests.filter((r) => r.method === "PUT");
    expect(puts.map((r) => r.path)).toEqual([`/applications/${APP_ID}/guilds/${DEV_GUILD}/commands`]);
    expect(puts[0]!.json).toEqual([{ type: 1, name: "debug", description: "Debug" }]);
  });
});

describe("a server the bot is not in", () => {
  const missing = { code: 50001, message: "Missing Access" };
  const link = `https://discord.com/oauth2/authorize?client_id=${APP_ID}&scope=bot+applications.commands`;

  test("is named, with the link that adds the bot to it", async () => {
    expect([installLink(APP_ID), installLink(APP_ID, DEV_GUILD)]).toEqual([link, `${link}&guild_id=${DEV_GUILD}`]);
    const cfg = { ...config(), guild: DEV_GUILD };
    const message = `The bot is not in server ${DEV_GUILD}, or may not add Commands there (Discord: Missing Access). Add it: ${link}&guild_id=${DEV_GUILD}`;
    await expect(plan(defs(ping), cfg, { transport: new MockTransport().reply(403, missing).fetch })).rejects.toThrow(new SyncError(message));
    const rest = { transport: new MockTransport().reply(200, []).reply(403, missing).fetch };
    await expect(apply(await plan(defs(ping), cfg, rest), cfg, rest)).rejects.toThrow(new SyncError(message));
  });

  test("any other failure stays Discord's", async () => {
    const forbidden = new MockTransport().reply(403, { code: 50013, message: "Missing Permissions" });
    await expect(plan(defs(ping), { ...config(), guild: DEV_GUILD }, { transport: forbidden.fetch })).rejects.toThrow("Missing Permissions");
    await expect(plan(defs(ping), config(), { transport: new MockTransport().reply(403, missing).fetch })).rejects.toThrow("(50001) Missing Access");
  });
});
