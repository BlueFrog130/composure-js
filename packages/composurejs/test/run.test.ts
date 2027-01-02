// app.run: work outside any request (a cron trigger, a timer), with the App's own loaders.
import { describe, expect, expectTypeOf, test, vi } from "vitest";
import { App, command, type Platform } from "composurejs";
import { createMessage } from "composurejs/rest";
import { chatInput, MockTransport, recordLogs, TestKey, TestPlatform } from "composurejs/testing";

const key = await TestKey.generate();
const env = { DISCORD_PUBLIC_KEY: key.publicKey, DISCORD_TOKEN: "secret" };
type BotEnv = { Bindings: typeof env; Data: { greeting: string } };

describe("app.run", () => {
  test("gives the env, Bot Data and a Bot Client on the App's Transport and Logger, and what the work returns", async () => {
    const mock = new MockTransport().reply(200, { id: "1" });
    const logs = recordLogs();
    const app = new App<BotEnv>({ data: () => ({ greeting: "hi" }), transport: mock.fetch, logger: logs.logger });
    const result = await app.run(env, undefined, async (c) => {
      c.log.info({ msg: "running", same: c.env === env });
      return (await createMessage(c.bot, "5", c.data.greeting)).id;
    });
    expectTypeOf(result).toEqualTypeOf<string>();
    expect(result).toBe("1");
    expect(mock.requests).toMatchObject([{ method: "POST", path: "/channels/5/messages", json: { content: "hi" } }]);
    expect(mock.requests[0]!.headers.get("authorization")).toBe("Bot secret");
    expect(logs.entries.filter((e) => e.level === "info")).toEqual([{ level: "info", msg: "running", same: true }]);
  });

  test("shares the loaded Credentials and Bot Data with requests", async () => {
    const data = vi.fn(() => ({ greeting: "hi" }));
    const credentials = vi.fn(() => ({ publicKey: key.publicKey }));
    const app = new App<BotEnv>({ data, credentials }).command(command({ name: "x", description: "X", handler: () => "x" }));
    const first = await app.run(env, undefined, (c) => c.data);
    expect((await app.fetch(await key.request(JSON.stringify(chatInput("x").build())), env)).status).toBe(200);
    expect(await app.run(env, undefined, (c) => c.data)).toBe(first);
    expect([data.mock.calls.length, credentials.mock.calls.length]).toEqual([1, 1]);
  });

  test("a failure is logged once and rejects; a loader's is retried by the next run", async () => {
    const logs = recordLogs();
    let broken = true;
    const app = new App<BotEnv>({
      logger: logs.logger,
      data: () => {
        if (broken) throw new Error("no config");
        return { greeting: "hi" };
      },
    });
    const work = vi.fn(() => {
      throw new Error("boom");
    });
    await expect(app.run(env, undefined, work)).rejects.toThrow("no config");
    expect(work).not.toHaveBeenCalled();
    broken = false;
    await expect(app.run(env, undefined, work)).rejects.toThrow("boom");
    expect(logs.entries).toMatchObject([
      { level: "error", msg: "app.run failed", error: { message: "no config" } },
      { level: "error", msg: "app.run failed", error: { message: "boom" } },
    ]);
  });

  test("missing Credentials reject, naming the variable", async () => {
    const logs = recordLogs();
    await expect(new App({ logger: logs.logger }).run({}, undefined, () => 1)).rejects.toThrow("DISCORD_PUBLIC_KEY is not set");
    expect(logs.entries).toHaveLength(1);
  });

  test("Background Work goes to the platform; without one, the run waits for it", async () => {
    const app = new App();
    const done: string[] = [];
    const work = (name: string) => (c: { waitUntil(p: Promise<unknown>): void }) => {
      c.waitUntil(
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          done.push(name);
          c.waitUntil(Promise.resolve().then(() => done.push(`${name}, later`)));
        })(),
      );
    };
    await app.run(env, undefined, work("alone"));
    await app.run(env, {}, work("no waitUntil"));
    expect(done).toEqual(["alone", "alone, later", "no waitUntil", "no waitUntil, later"]);

    const platform = new TestPlatform();
    await app.run(env, platform satisfies Platform, work("platform"));
    expect(done).toHaveLength(4);
    await platform.runBackground();
    expect(done).toHaveLength(6);
  });
});
