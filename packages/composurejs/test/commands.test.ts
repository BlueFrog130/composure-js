import { describe, expect, expectTypeOf, test, vi } from "vitest";
import {
  App,
  AppConfigError,
  command,
  createFactory,
  defineChoices,
  group,
  messageCommand,
  option,
  type PartialChannel,
  type ResolvedUser,
  type Role,
  userCommand,
} from "composurejs";
import { type SyncConfig, targets } from "composurejs/sync";
import * as t from "composurejs/testing";

const Flavor = defineChoices({ chocolate: "Chocolate chip", oat: "Oatmeal raisin" });

describe("Options", () => {
  test("handler values are inferred from the definition", () => {
    command({
      name: "cookie",
      description: "Give someone a cookie",
      options: {
        user: option.user("Who gets it"),
        count: option.integer("How many", { min: 1, max: 12 }).optional(),
        flavor: option.string("Flavor").choices(Flavor),
        channel: option.channel("Where").optional(),
        role: option.role("Role").optional(),
        loud: option.boolean("Loud?").optional(),
      },
      handler: (_c, values) => {
        expectTypeOf(values).toEqualTypeOf<{
          user: ResolvedUser;
          flavor: "chocolate" | "oat";
          count?: number;
          channel?: PartialChannel;
          role?: Role;
          loud?: boolean;
        }>();
        return "ok";
      },
    });
  });

  test("values arrive resolved; optional ones may be missing", async () => {
    let seen: unknown;
    const app = new App().command(
      command({
        name: "cookie",
        description: "Cookie",
        options: {
          user: option.user("Who"),
          count: option.integer("How many").optional(),
          flavor: option.string("Flavor").choices(Flavor),
          ratio: option.number("Ratio").optional(),
          where: option.channel("Where").optional(),
          role: option.role("Role").optional(),
          who: option.mentionable("Who else").optional(),
          file: option.attachment("File").optional(),
        },
        handler: (_c, values) => ((seen = values), `${values.user.displayName} gets ${values.count ?? 1} ${values.flavor}`),
      }),
    );
    const res = await t.answer(
      app,
      t
        .chatInput("cookie")
        .user("user", { id: "2", username: "bob", global_name: "Bob" }, { nick: "Bobby" })
        .option("flavor", "oat")
        .option("ratio", 0.5)
        .channel("where", { id: "7", name: "cookies" })
        .role("role", { id: "8", name: "bakers" })
        .user("who", { id: "3", username: "carol", global_name: null })
        .attachment("file", { id: "9", filename: "recipe.txt" }),
    );
    expect(res.text).toBe("Bobby gets 1 oat");
    expect(seen).toMatchObject({
      user: { id: "2", displayName: "Bobby", member: { nick: "Bobby" } },
      ratio: 0.5,
      where: { id: "7", name: "cookies" },
      role: { id: "8", name: "bakers" },
      who: { id: "3", displayName: "carol" },
      file: { id: "9", filename: "recipe.txt" },
    });
    expect(seen).not.toHaveProperty("count");
  });

  test("a user's displayName falls back to global name, then username; no member in DMs", async () => {
    let seen: ResolvedUser | undefined;
    const app = new App().command(command({ name: "u", description: "U", options: { u: option.user("U") }, handler: (_c, { u }) => ((seen = u), "ok") }));
    await t.answer(app, t.chatInput("u").inDm().user("u", { id: "2", username: "bob", global_name: "Bob" }));
    expect(seen).toMatchObject({ displayName: "Bob", member: undefined });
  });

  test("Options that do not match the definition answer generically and warn", async () => {
    const { logger, entries } = t.recordLogs();
    const app = new App({ logger }).command(command({ name: "x", description: "X", options: { n: option.integer("N") }, handler: () => "ok" }));
    expect((await t.answer(app, t.chatInput("x"))).text).toBe("Something went wrong.");
    expect((await t.answer(app, t.chatInput("x").option("n", "not a number"))).text).toBe("Something went wrong.");
    expect(entries.map((e) => [e.level, e.msg])).toEqual([
      ["warn", "Invalid Options"],
      ["warn", "Invalid Options"],
    ]);
  });

  test("the definition sends required Options first and maps every setting", () => {
    const cookie = command({
      name: "cookie",
      description: "Cookie",
      options: {
        count: option.integer("How many", { min: 1, max: 12 }).optional(),
        user: option.user("Who"),
        note: option.string("Note", { maxLength: 50 }).autocomplete(() => []),
        flavor: option.string("Flavor").choices(Flavor),
        where: option.channel("Where", { types: [0, 5] }).optional(),
      },
      contexts: ["guild", "botDm"],
      integrationTypes: ["guildInstall", "userInstall"],
      defaultMemberPermissions: 8n,
      nsfw: false,
      scope: "dev",
      handler: () => "ok",
    });
    expect(cookie.definition()).toEqual({
      type: 1,
      name: "cookie",
      description: "Cookie",
      options: [
        { type: 6, name: "user", description: "Who", required: true },
        { type: 3, name: "note", description: "Note", required: true, autocomplete: true, max_length: 50 },
        {
          type: 3,
          name: "flavor",
          description: "Flavor",
          required: true,
          choices: [
            { name: "Chocolate chip", value: "chocolate" },
            { name: "Oatmeal raisin", value: "oat" },
          ],
        },
        { type: 4, name: "count", description: "How many", min_value: 1, max_value: 12 },
        { type: 7, name: "where", description: "Where", channel_types: [0, 5] },
      ],
      contexts: [0, 1],
      integration_types: [0, 1],
      default_member_permissions: "8",
      nsfw: false,
    });
  });

  test("Discord's rules are checked with the offending path", () => {
    const many = Object.fromEntries(Array.from({ length: 26 }, (_, i) => [`o${i}`, option.string("x")]));
    expect(() => command({ name: "x", description: "X", options: many, handler: () => "x" })).toThrow('Command "/x": at most 25 Options, it has 26');
    expect(() => command({ name: "x", description: "X", options: { Bad: option.string("x") }, handler: () => "x" })).toThrow('Command "/x" option "Bad" must be 1-32 lowercase');
    expect(() => option.string("")).toThrow(AppConfigError);
    expect(() =>
      option
        .string("x")
        .choices(Flavor)
        .autocomplete(() => []),
    ).toThrow("both choices and autocomplete");
    const tooMany = defineChoices(Array.from({ length: 26 }, (_, i) => ({ name: `c${i}`, value: `c${i}` })));
    expect(() => command({ name: "x", description: "X", options: { c: option.string("c").choices(tooMany) }, handler: () => "x" })).toThrow("at most 25 choices");
    expect(() => command({ name: "x", description: "X", options: { n: option.integer("n", { min: 5, max: 1 }) }, handler: () => "x" })).toThrow("min is greater than max");
  });

  const defined = (o: unknown) => () => command({ name: "x", description: "X", options: { o } as never, handler: () => "x" });
  const choices = (...values: unknown[]) => values.map((value, i) => ({ name: `c${i}`, value })) as never;
  const whole = "must be a whole number within 2^53";

  test.each([
    ["minLength above maxLength", option.string("o", { minLength: 10, maxLength: 5 }), "minLength is greater than maxLength"],
    ["fractional length", option.string("o", { minLength: 1.5 }), "minLength must be a whole number up to 6000"],
    [
      "two choices, one name",
      option.string("o").choices([
        { name: "A", value: "a" },
        { name: "A", value: "b" },
      ]),
      'two choices are named "A"',
    ],
    ["string choice of an integer", option.integer("o").choices(choices("1")), `choice "c0" value ${whole}, not string 1`],
    ["fractional choice of an integer", option.integer("o").choices(choices(1, 1.5)), `choice "c1" value ${whole}, not number 1.5`],
    ["string choice of a number", option.number("o").choices(choices("1.5")), 'choice "c0" value must be a finite number, not string 1.5'],
    ["fractional integer bound", option.integer("o", { min: 0.5 }), `min ${whole}, not number 0.5`],
    ["integer bound past 2^53", option.integer("o", { max: 2 ** 53 }), `max ${whole}`],
    ["infinite bound", option.number("o", { max: Number.POSITIVE_INFINITY }), "max must be a finite number, not number Infinity"],
  ])("%s", (_, o, message) => {
    expect(defined(o)).toThrow(AppConfigError);
    expect(defined(o)).toThrow(`Command "/x" option "o"`);
    expect(defined(o)).toThrow(message);
  });

  test("two choices may share a value, and a channel type listed twice is sent once", () => {
    const alias = option.string("o").choices([
      { name: "United States", value: "us" },
      { name: "USA", value: "us" },
    ]);
    expect(defined(alias)).not.toThrow();
    expect(defined(option.channel("o", { types: [0, 0] }))().definition()).toMatchObject({ options: [{ channel_types: [0] }] });
  });

  test("empty or repeated contexts, and permissions that are no bit set", () => {
    const top = (extra: object) => () => userCommand({ name: "Wave", handler: () => "x", ...extra });
    expect(top({ contexts: [] })).toThrow(`User Command "Wave": contexts must list at least one, each once, or be left out`);
    expect(top({ integrationTypes: ["userInstall", "userInstall"] })).toThrow("integrationTypes must list at least one, each once");
    expect(top({ defaultMemberPermissions: "admin" })).toThrow("defaultMemberPermissions must be a bigint");
  });

  test("integer choices narrow to their values", () => {
    const Size = defineChoices([
      { name: "Small", value: 1 },
      { name: "Large", value: 3 },
    ]);
    command({
      name: "size",
      description: "Size",
      options: { size: option.integer("Size").choices(Size) },
      handler: (_c, { size }) => {
        expectTypeOf(size).toEqualTypeOf<1 | 3>();
        return "ok";
      },
    });
  });
});

describe("Limits of what one Sync sends, checked by Sync", () => {
  const sync = (app: App, config: Partial<SyncConfig> = {}) => targets(app.definitions(), { token: "", applicationId: "", scopes: {}, ...config });
  const long = (i: number) => "x".repeat(100 - String(i).length) + i;
  const wide = (localizations?: object) =>
    command({
      name: "wide",
      description: "Wide",
      options: Object.fromEntries(
        Array.from({ length: 2 }, (_, o) => [`o${o}`, option.string("O").choices(Array.from({ length: 25 }, (_, i) => ({ name: long(i), value: `${long(i).slice(50)}` })))]),
      ),
      handler: () => "x",
      ...(localizations && { localizations }),
    });

  test("8000 characters per Command, each text at its longest translation", () => {
    expect(() => sync(new App().command(wide()))).not.toThrow();
    // 7514 characters: a shorter translation counts for nothing, a longer one by its excess.
    const fr = (length: number) => ({ options: { o0: { choices: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [long(i).slice(50), "y".repeat(length)])) } } });
    expect(() => sync(new App().command(wide({ fr: fr(100), de: fr(50) })))).not.toThrow();
    const bigger = group({
      name: "big",
      description: "Big",
      subcommands: [
        wide(),
        command({
          name: "more",
          description: "M".repeat(100),
          options: { o: option.string("O".repeat(100)).choices(Array.from({ length: 5 }, (_, i) => ({ name: long(i), value: `${i}` }))) },
          handler: () => "x",
        }),
      ],
    });
    expect(() => sync(new App().command(bigger))).toThrow(/^\/big has \d+ characters of names, descriptions and choice values.* the limit is 8000\. Shorten them/);
  });

  test("100 slash Commands and 15 context menu Commands of each kind, per target", () => {
    const app = new App();
    const slash = (i: number, scope?: string) => command({ name: `c${i}`, description: "C", handler: () => "x", ...(scope && { scope }) });
    for (let i = 0; i < 100; i++) app.command(slash(i));
    app.command(slash(100, "staff"));
    for (let i = 0; i < 15; i++) app.command(userCommand({ name: `U${i}`, handler: () => "x" })).command(messageCommand({ name: `M${i}`, handler: () => "x" }));
    expect(() => sync(app, { scopes: { STAFF: ["100000000000000001"] } })).not.toThrow();
    // What `--guild` sends to one server counts together.
    expect(() => sync(app, { guild: "100000000000000001" })).toThrow("/c100 is Command 101 of its type for guild 100000000000000001; Discord takes 100.");
    app.command(slash(101));
    expect(() => sync(app, { scopes: { STAFF: ["100000000000000001"] } })).toThrow("/c101 is Command 101 of its type for global; Discord takes 100.");
  });
});

describe("Groups", () => {
  const ban = command({ name: "ban", description: "Ban", options: { user: option.user("Who") }, handler: (_c, { user }) => `banned ${user.username}` });
  const add = command({ name: "add", description: "Add role", options: { role: option.role("Role") }, handler: (_c, { role }) => `added ${role.name}` });
  const admin = group({
    name: "admin",
    description: "Admin tools",
    subcommands: [ban, group({ name: "role", description: "Roles", subcommands: [add] })],
    defaultMemberPermissions: "0",
  });

  test("dispatch to subcommands and nested Groups", async () => {
    const app = new App().command(admin);
    expect((await t.answer(app, t.chatInput("admin").subcommand("ban").user("user", { id: "2", username: "bob" }))).text).toBe("banned bob");
    expect((await t.answer(app, t.chatInput("admin").subcommand("role", "add").role("role", { id: "8", name: "mods" }))).text).toBe("added mods");
  });

  test("an unknown subcommand answers generically", async () => {
    const app = new App({ logger: t.recordLogs().logger }).command(admin);
    expect((await t.answer(app, t.chatInput("admin").subcommand("kick"))).text).toBe("Something went wrong.");
  });

  test("the definition nests subcommands and groups", () => {
    expect(admin.definition()).toEqual({
      type: 1,
      name: "admin",
      description: "Admin tools",
      default_member_permissions: "0",
      options: [
        { type: 1, name: "ban", description: "Ban", options: [{ type: 6, name: "user", description: "Who", required: true }] },
        {
          type: 2,
          name: "role",
          description: "Roles",
          options: [{ type: 1, name: "add", description: "Add role", options: [{ type: 8, name: "role", description: "Role", required: true }] }],
        },
      ],
    });
  });

  test("Groups nest one level; subcommands carry no top-level settings", () => {
    const inner = group({ name: "b", description: "B", subcommands: [group({ name: "c", description: "C", subcommands: [ban] })] });
    expect(() => group({ name: "a", description: "A", subcommands: [inner] })).toThrow('Group "/a" > "b" > "c": Groups nest only one level deep');
    const scoped = command({ name: "s", description: "S", scope: "dev", handler: () => "x" });
    expect(() => group({ name: "a", description: "A", subcommands: [scoped] })).toThrow("scope can only be set on top-level Commands");
    expect(() => group({ name: "a", description: "A", subcommands: [ban, ban] })).toThrow('subcommand "ban" is listed twice');
    expect(() => group({ name: "a", description: "A", subcommands: [] })).toThrow("needs 1-25 subcommands");
  });
});

describe("context menu Commands", () => {
  test("user Commands get the resolved target user", async () => {
    const app = new App().command(userCommand({ name: "High five", handler: (_c, target) => `🙏 ${target.displayName}` }));
    expect((await t.answer(app, t.userCommand("High five").target({ id: "2", username: "bob", global_name: "Bob" }, { nick: "B" }))).text).toBe("🙏 B");
  });

  test("message Commands get the resolved target message", async () => {
    const app = new App().command(messageCommand({ name: "Quote", contexts: ["guild"], handler: (_c, message) => `> ${message.content}` }));
    expect((await t.answer(app, t.messageCommand("Quote").target({ content: "hi there" }))).text).toBe("> hi there");
  });

  test("names share a namespace only within a command type", () => {
    const a = command({ name: "quote", description: "Quote", handler: () => "x" });
    const b = messageCommand({ name: "quote", handler: () => "x" });
    expect(() => new App().command(a).command(b).check()).not.toThrow();
    expect(() => new App().command(b).command(b).check()).toThrow('Message Command "quote" is listed twice');
    expect(b.definition()).toEqual({ type: 3, name: "quote" });
  });
});

describe("Localizations", () => {
  const Flavor = defineChoices({ choc: "Chocolate", oat: "Oatmeal" });

  test("names, descriptions, Option names and Choice names go into the definition per locale", () => {
    const cookie = command({
      name: "cookie",
      description: "Give a cookie",
      options: { flavor: option.string("Flavor").choices(Flavor), count: option.integer("How many").optional() },
      localizations: {
        fr: { name: "biscuit", description: "Donner un biscuit", options: { flavor: { name: "parfum", choices: { choc: "Chocolat" } } } },
        de: { description: "Einen Keks geben", options: { count: { description: "Wie viele" } } },
      },
      handler: () => "ok",
    });
    expect(cookie.definition()).toEqual({
      type: 1,
      name: "cookie",
      description: "Give a cookie",
      name_localizations: { fr: "biscuit" },
      description_localizations: { fr: "Donner un biscuit", de: "Einen Keks geben" },
      options: [
        {
          type: 3,
          name: "flavor",
          description: "Flavor",
          name_localizations: { fr: "parfum" },
          required: true,
          choices: [
            { name: "Chocolate", name_localizations: { fr: "Chocolat" }, value: "choc" },
            { name: "Oatmeal", value: "oat" },
          ],
        },
        { type: 4, name: "count", description: "How many", description_localizations: { de: "Wie viele" } },
      ],
    });
  });

  test("Groups, subcommands and context menu Commands carry their own", () => {
    const sub = command({ name: "ban", description: "Ban", localizations: { fr: { name: "bannir" } }, handler: () => "ok" });
    const admin = group({ name: "admin", description: "Admin", localizations: { fr: { name: "administration" } }, subcommands: [sub] });
    expect(admin.definition()).toMatchObject({ name_localizations: { fr: "administration" }, options: [{ name: "ban", name_localizations: { fr: "bannir" } }] });
    expect(userCommand({ name: "High five", localizations: { fr: { name: "Tape là" } }, handler: () => "ok" }).definition()).toMatchObject({
      name_localizations: { fr: "Tape là" },
    });
  });

  test("localized names follow the original's rules; unknown Options and Choices are named", () => {
    const base = { description: "D", handler: () => "ok" };
    expect(() => command({ name: "x", ...base, localizations: { fr: { name: "Pas Bon" } } })).toThrow('Command "/x" name (fr) "Pas Bon" must be 1-32 lowercase');
    expect(() => command({ name: "x", ...base, options: { a: option.string("A") }, localizations: { fr: { options: { b: { name: "b" } } as never } } })).toThrow(
      'Command "/x" (fr): localizes option "b", which it does not have',
    );
    expect(() =>
      command({ name: "x", ...base, options: { a: option.string("A").choices(Flavor) }, localizations: { fr: { options: { a: { choices: { mint: "Menthe" } } } } } }),
    ).toThrow('localizes choice "mint", which it does not have');
    expect(() => userCommand({ name: "u", handler: () => "ok", localizations: { fr: { description: "x" } as never } })).toThrow("context menu Commands have no description");
  });
});

describe("autocomplete", () => {
  const flavors = ["chocolate", "oat", "peanut", "sugar"];
  const suggest = vi.fn((_c: unknown, input: string, others: Record<string, unknown>) =>
    flavors.filter((f) => f.startsWith(input)).map((f) => (others.fancy ? { name: f.toUpperCase(), value: f } : f)),
  );
  const cookie = command({
    name: "cookie",
    description: "Cookie",
    options: { flavor: option.string("Flavor").autocomplete(suggest), fancy: option.boolean("Fancy").optional() },
    handler: () => "ok",
  });

  test("suggestions answer the focused Option; strings become Choices", async () => {
    const app = new App().command(cookie);
    const res = await t.answer(app, t.autocomplete("cookie").focused("flavor", "o"));
    expect(res.body).toEqual({ type: 8, data: { choices: [{ name: "oat", value: "oat" }] } });
    const fancy = await t.answer(app, t.autocomplete("cookie").option("fancy", true).focused("flavor", "p"));
    expect(fancy.body).toEqual({ type: 8, data: { choices: [{ name: "PEANUT", value: "peanut" }] } });
  });

  test("at most 25 suggestions are sent", async () => {
    const many = command({
      name: "many",
      description: "Many",
      options: { n: option.integer("N").autocomplete(() => Array.from({ length: 40 }, (_, i) => i)) },
      handler: () => "ok",
    });
    const res = await t.answer(new App().command(many), t.autocomplete("many").focused("n", "", 4));
    expect((res.data!.choices as unknown[]).length).toBe(25);
  });

  test("over-long names are cut; empty names and over-long values are dropped and logged", async () => {
    const { logger, entries } = t.recordLogs();
    const long = command({
      name: "long",
      description: "Long",
      options: {
        q: option
          .string("Q")
          .autocomplete(() => [
            { name: "n".repeat(120), value: "ok" },
            { name: `${"n".repeat(98)}🍪🍪`, value: "emoji" },
            { name: "", value: "empty" },
            { name: "v", value: "v".repeat(101) },
            "fine",
          ]),
      },
      handler: () => "ok",
    });
    const res = await t.answer(new App({ logger }).command(long), t.autocomplete("long").focused("q", ""));
    expect(res.data!.choices).toEqual([
      { name: `${"n".repeat(99)}…`, value: "ok" },
      { name: `${"n".repeat(98)}…`, value: "emoji" },
      { name: "fine", value: "fine" },
    ]);
    expect(entries.filter((e) => e.level === "warn")).toHaveLength(2);
  });

  test("works inside Groups", async () => {
    const app = new App().command(group({ name: "bake", description: "Bake", subcommands: [cookie] }));
    const res = await t.answer(app, t.autocomplete("bake").subcommand("cookie").focused("flavor", "su"));
    expect(res.data).toEqual({ choices: [{ name: "sugar", value: "sugar" }] });
  });

  test("a failing handler logs and suggests nothing", async () => {
    const { logger, entries } = t.recordLogs();
    const broken = command({
      name: "b",
      description: "B",
      options: {
        q: option.string("Q").autocomplete(() => {
          throw new Error("db down");
        }),
      },
      handler: () => "ok",
    });
    const res = await t.answer(new App({ logger }).command(broken), t.autocomplete("b").focused("q", "x"));
    expect(res.body).toEqual({ type: 8, data: { choices: [] } });
    expect(entries[0]).toMatchObject({ level: "error", msg: "Autocomplete failed", error: { message: "db down" } });
  });
});

describe("createFactory", () => {
  test("binds the Env so c.env and c.data are typed", async () => {
    type BotEnv = { Bindings: { PREFIX: string }; Data: { emoji: string } };
    const f = createFactory<BotEnv>();
    const hi = f.command({
      name: "hi",
      description: "Hi",
      options: { name: option.string("Name") },
      handler: (c, { name }) => {
        expectTypeOf(c.env.PREFIX).toEqualTypeOf<string>();
        expectTypeOf(c.data.emoji).toEqualTypeOf<string>();
        return `${c.env.PREFIX}${name}${c.data.emoji}`;
      },
    });
    const app = f.app({ data: () => ({ emoji: "👋" }) }).command(hi);
    expect((await t.answer(app, t.chatInput("hi").option("name", "Bob"), { env: { PREFIX: "> " } })).text).toBe("> Bob👋");
  });

  test("Commands written without an Env fit any App", () => {
    const app = new App<{ Bindings: { KV: object }; Data: { n: number } }>();
    app.command(command({ name: "plain", description: "Plain", handler: () => "x" }));
  });
});
