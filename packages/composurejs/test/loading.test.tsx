// Credentials and Bot Data loaders on an isolate's first requests (ADR 0008), and what Auto Defer
// (ADR 0027) makes of a slow one.
import { describe, expect, test, vi } from "vitest";
import { App, type AppOptions, Button, command, group, MAX_BODY_BYTES, Modal, Row, Text } from "composurejs";
import { answer, autocomplete, chatInput, ping, recordLogs, TestKey, webhookEvent } from "composurejs/testing";
import { FakeDiscord } from "./fake-discord.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type E = { Data: { greeting: string } };

const key = await TestKey.generate();
const greet = command<{}, E>({ name: "greet", description: "G", handler: (c) => c.data.greeting });

function make(data: () => Promise<E["Data"]>, options: AppOptions<E> = {}) {
  const logs = recordLogs();
  const discord = new FakeDiscord();
  const app = new App<E>({ credentials: { publicKey: key.publicKey }, data, logger: logs.logger, transport: discord.fetch, ...options }).command(greet);
  return { app, logs, discord };
}
const signed = (body: unknown, url?: string) => key.request(JSON.stringify(body), url ? { url } : {});
const greetNow = async (app: App<E>, platform = {}) => (await app.fetch(await signed(chatInput("greet").build()), {}, platform)).json();

describe("a slow Bot Data loader", () => {
  test("is covered by Auto Defer: the answer follows", async () => {
    const { app, discord } = make(async () => (await sleep(60), { greeting: "hello" }), { autoDefer: { after: 5 }, credentials: undefined as never });
    expect(await discord.see(app as unknown as App, chatInput("greet"))).toBe("public: hello");
    expect(discord.requests).toEqual(["PATCH @original 200"]);
  });

  test("that fails after the deferral still leaves a message, and is retried", async () => {
    const data = vi
      .fn()
      .mockImplementationOnce(async () => {
        await sleep(40);
        throw new Error("db down");
      })
      .mockResolvedValue({ greeting: "hello" });
    const { app, discord, logs } = make(data, { autoDefer: { after: 5 }, credentials: undefined as never });
    expect(await discord.see(app as unknown as App, chatInput("greet"))).toBe("private: Something went wrong.");
    expect(logs.entries.filter((e) => e.level === "error")).toMatchObject([
      { msg: expect.stringMatching(/Loading Bot Data failed/), command: "greet", error: { message: "db down" } },
    ]);
    expect(await new FakeDiscord().see(app as unknown as App, chatInput("greet"))).toBe("public: hello");
  });

  test("that never settles fails once, within the limit; the next request loads again", async () => {
    const data = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ greeting: "hello" });
    const { app, logs } = make(data, { loadTimeout: 20 });
    expect(await greetNow(app)).toMatchObject({ type: 4, data: { content: "Something went wrong.", flags: 64 } });
    expect((logs.entries[0]?.error as Error).message).toBe("The App's data loader did not finish within 20ms (loadTimeout)");
    expect(await greetNow(app)).toMatchObject({ data: { content: "hello" } });
  });
});

describe("loaders", () => {
  test("run once for requests that arrive together, and are handed to the platform", async () => {
    const data = vi.fn(async () => (await sleep(10), { greeting: "hello" }));
    const credentials = vi.fn(async () => (await sleep(5), { publicKey: key.publicKey }));
    const { app } = make(data, { credentials });
    const waited: Promise<unknown>[] = [];
    const platform = { waitUntil: (p: Promise<unknown>) => void waited.push(p) };
    const all = await Promise.all([greetNow(app, platform), greetNow(app, platform), greetNow(app, platform)]);
    expect(all.map((r) => (r as { data: { content: string } }).data.content)).toEqual(["hello", "hello", "hello"]);
    expect([credentials.mock.calls.length, data.mock.calls.length, waited.length]).toEqual([1, 1, 2]);
  });

  test("leave no timer behind", async () => {
    const { app } = make(async () => ({ greeting: "hello" }));
    const request = await signed(chatInput("greet").build());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect((await app.fetch(request)).status).toBe(200);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("do not run for a request that is not from Discord, and Bot Data not for a Ping", async () => {
    const data = vi.fn(async () => ({ greeting: "hello" }));
    const credentials = vi.fn(async () => ({ publicKey: key.publicKey }));
    const { app } = make(data, { credentials });
    const post = (headers: HeadersInit = {}) => new Request("https://bot.test/interactions", { method: "POST", body: "{}", headers });
    expect((await app.fetch(new Request("https://bot.test/interactions"))).status).toBe(405);
    expect((await app.fetch(post())).status).toBe(401);
    expect(credentials).not.toHaveBeenCalled();
    const other = await TestKey.generate();
    expect((await app.fetch(await other.request(JSON.stringify(chatInput("greet").build())))).status).toBe(401);
    expect(await (await app.fetch(await signed(ping().build()))).json()).toEqual({ type: 1 });
    expect(data).not.toHaveBeenCalled();
  });

  test("a failure shows no Choices for autocomplete", async () => {
    const { app } = make(async () => Promise.reject(new Error("db down")));
    const res = await app.fetch(await signed(autocomplete("greet").focused("q", "a").build()));
    expect(await res.json()).toEqual({ type: 8, data: { choices: [] } });
  });

  test("Webhook Events: a failure is a 500, which Discord sends again; a slow load does not hold up the 204", async () => {
    const event = webhookEvent("ENTITLEMENT_CREATE", { id: "1", sku_id: "2" });
    const failing = make(async () => Promise.reject(new Error("db down")));
    failing.app.events(() => {});
    expect((await failing.app.fetch(await signed(event, "https://bot.test/events"), {}, { waitUntil() {} })).status).toBe(500);

    const request = await signed(event, "https://bot.test/events");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const seen: string[] = [];
      const slow = make(async () => (await sleep(3500), { greeting: "hello" }));
      slow.app.events((c) => void seen.push(c.data.greeting));
      const work: Promise<unknown>[] = [];
      let status: number | undefined;
      const response = slow.app.fetch(request, {}, { waitUntil: (p) => void work.push(p) }).then((r) => (status = r.status));
      // The signature check is real work outside the fake clock.
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2));
      await vi.advanceTimersByTimeAsync(2000);
      await response;
      expect([status, seen]).toEqual([204, []]);
      await vi.advanceTimersByTimeAsync(1500);
      await Promise.all(work);
      expect(seen).toEqual(["hello"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

test("a body over the limit is refused without reading all of it", async () => {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(256 * 1024));
    },
  });
  const headers = { "X-Signature-Ed25519": "0".repeat(128), "X-Signature-Timestamp": "1" };
  const request = new Request("https://bot.test/interactions", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  const { app } = make(async () => ({ greeting: "" }));
  expect((await app.fetch(request)).status).toBe(413);
  expect(pulled * 256 * 1024).toBeLessThan(2 * MAX_BODY_BYTES);
});

test("an Interaction without the data its type promises is answered", async () => {
  const { app } = make(async () => ({ greeting: "" }));
  const base = { ...chatInput("greet").build(), data: undefined };
  for (const interaction of [base, { ...base, type: 3 }, { ...base, type: 3, data: {} }, { ...base, type: 5, data: null }]) {
    const res = await app.fetch(await signed(interaction));
    expect([res.status, ((await res.json()) as { type: number }).type]).toEqual([200, 4]);
  }
});

const slowModal = async () => {
  await sleep(40);
  return (
    <Modal title="T" customId="t">
      <Text>x</Text>
    </Modal>
  );
};
const Open = () => (
  <Row>
    <Button onClick={() => slowModal()}>Open</Button>
    <Button onClick={() => <Open />}>Again</Button>
  </Row>
);

describe("autoDefer inside a Group", () => {
  const open = command({ name: "open", description: "O", handler: () => <Open /> });
  const quick = { autoDefer: { after: 5 } };
  const app = new App(quick).command(
    group({
      name: "g",
      description: "G",
      subcommands: [
        command({ name: "off", description: "O", autoDefer: false, handler: () => <Open /> }),
        open,
        group({
          name: "nested",
          description: "N",
          autoDefer: false,
          subcommands: [
            command({ name: "slow", description: "S", handler: slowModal }),
            open,
            command({ name: "own", description: "O", autoDefer: "ephemeral", handler: async () => (await sleep(40), "x") }),
          ],
        }),
      ],
    }),
  );
  const customId = (res: Awaited<ReturnType<typeof answer>>) => res.allComponents.find((c) => c.label === "Open")!.custom_id as string;

  test("a nested Group's setting covers its subcommands, unless they set their own", async () => {
    expect((await answer(app, chatInput("g").subcommand("nested", "slow"))).type).toBe(9);
    expect((await answer(app, chatInput("g").subcommand("nested", "own"))).body).toEqual({ type: 5, data: { flags: 64 } });
  });

  test("a subcommand's setting covers the buttons it renders, and those they render", async () => {
    for (const path of [["off"], ["nested", "open"]] as [string, string?][]) {
      const shown = await answer(app, chatInput("g").subcommand(...(path as [string])));
      expect((await answer(app, shown.click("Open"))).type).toBe(9);
      const again = await answer(app, shown.click("Again"));
      expect(customId(again)).toBe(customId(shown));
    }
    // Without a setting of its own, nothing is added to the custom_id.
    const plain = await answer(app, chatInput("g").subcommand("open"));
    expect(customId(plain)).toMatch(/^_[\w-]{7}~[0-9a-z]{5}$/);
    expect((await answer(app, plain.click("Open"))).type).toBe(6);
  });
});
