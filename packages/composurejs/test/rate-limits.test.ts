// Rate limits against a simulated Discord: fixed windows per bucket and major parameter, counted
// when a request arrives, with the headers Discord sends.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Logger, RateLimitedError, RequestTimeoutError } from "composurejs";
import { BotClient, createMessage, getChannel, getMessages, getUser, modifyChannel, type RestOptions } from "composurejs/rest";

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Discord with one rule: `limit` requests per `window` ms for each method, route and id. */
class Discord {
  /** When each request arrived, by its path and body, with the status it got. */
  readonly log: { at: number; path: string; content: string | undefined; status: number }[] = [];
  readonly #windows = new Map<string, { end: number; used: number }>();
  readonly #start = Date.now();
  constructor(
    readonly limit: number,
    readonly window: number,
    /** One way, for the nth request. */
    readonly latency: (n: number) => number = () => 50,
  ) {}

  readonly fetch = async (request: Request): Promise<Response> => {
    const n = this.log.length;
    const path = new URL(request.url).pathname.replace("/api/v10", "");
    const entry = { at: 0, path, content: undefined as string | undefined, status: 200 };
    this.log.push(entry);
    const latency = this.latency(n);
    if (request.method === "POST") entry.content = ((await request.json()) as { content: string }).content;
    await sleep(latency);
    const now = Date.now();
    entry.at = now - this.#start;
    const key = `${request.method} ${path}`;
    let window = this.#windows.get(key);
    if (!window || window.end <= now) this.#windows.set(key, (window = { end: now + this.window, used: 0 }));
    const limited = window.used >= this.limit;
    if (!limited) window.used++;
    entry.status = limited ? 429 : 200;
    const resetAfter = (window.end - now) / 1000;
    const headers = {
      "X-RateLimit-Bucket": `hash of ${key.replace(/\d+/g, "")}`,
      "X-RateLimit-Limit": String(this.limit),
      "X-RateLimit-Remaining": String(this.limit - window.used),
      "X-RateLimit-Reset": String(window.end / 1000),
      "X-RateLimit-Reset-After": String(resetAfter),
    };
    const response = Response.json(limited ? { retry_after: resetAfter, global: false } : { id: String(n) }, { status: entry.status, headers });
    await sleep(latency);
    return response;
  };

  count(status: number): number {
    return this.log.filter((r) => r.status === status).length;
  }
}

const client = (transport: (request: Request) => Promise<Response>, options: RestOptions = {}) => new BotClient("t", { transport, logger: quiet, ...options });
const burst = (n: number, send: (i: number) => Promise<unknown>) => Promise.allSettled(Array.from({ length: n }, (_, i) => send(i)));
const numbers = (n: number) => Array.from({ length: n }, (_, i) => String(i));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("rate limits", () => {
  test("25 parallel sends to one channel, 5 a second: all arrive, in order, without a 429", async () => {
    const discord = new Discord(5, 1000);
    const bot = client(discord.fetch);
    const sent = burst(25, (i) => createMessage(bot, "1", String(i)));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await sent).every((r) => r.status === "fulfilled")).toBe(true);
    expect(discord.count(429)).toBe(0);
    // Served in order, window by window; within one they leave together.
    const windows = numbers(5).map((w) => discord.log.slice(Number(w) * 5, Number(w) * 5 + 5).map((r) => Number(r.content)));
    expect(windows.flatMap((w) => w.sort((a, b) => a - b))).toEqual(numbers(25).map(Number));
    // Five windows, no more: the first request goes alone, the rest as soon as its answer tells the limit.
    expect(discord.log[1]!.at).toBeLessThanOrEqual(250);
    expect(discord.log[24]!.at).toBeLessThan(4600);
  });

  test("answers out of order, with latencies all over the place", async () => {
    const discord = new Discord(5, 1000, (n) => 10 + ((n * 37) % 90));
    const bot = client(discord.fetch);
    const sent = burst(25, (i) => createMessage(bot, "1", String(i)));
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await sent).every((r) => r.status === "fulfilled")).toBe(true);
    expect(discord.count(429)).toBe(0);
  });

  test("a limit learned on one channel holds for the others, which then start in parallel", async () => {
    const discord = new Discord(5, 1000);
    const bot = client(discord.fetch);
    const first = createMessage(bot, "1", "x");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    const start = discord.log.length;
    const sent = burst(10, (i) => createMessage(bot, i < 5 ? "2" : "3", String(i)));
    await vi.advanceTimersByTimeAsync(60);
    expect(discord.log.length - start).toBe(10);
    await vi.advanceTimersByTimeAsync(200);
    await sent;
    expect(discord.count(429)).toBe(0);
  });

  test("requests that time out or fail give their slot back", async () => {
    const discord = new Discord(2, 1000);
    let n = 0;
    const transport = (request: Request) => {
      n++;
      if (n === 2) return new Promise<Response>(() => {});
      if (n === 3) return Promise.reject(new TypeError("fetch failed"));
      return discord.fetch(request);
    };
    const bot = client(transport, { timeout: 300 });
    await Promise.all([createMessage(bot, "1", "a"), vi.advanceTimersByTimeAsync(1200)]);
    const failing = burst(2, () => createMessage(bot, "1", "b"));
    await vi.advanceTimersByTimeAsync(300);
    expect((await failing).map((r) => r.status === "rejected" && (r.reason as Error).name)).toEqual(["RequestTimeoutError", expect.any(String)]);
    const before = Date.now();
    await Promise.all([burst(2, () => createMessage(bot, "1", "c")), vi.advanceTimersByTimeAsync(100)]);
    expect(discord.count(200)).toBe(3);
    expect(Date.now() - before).toBe(100);
  });

  test("a first request that hangs holds the others up for a second at most", async () => {
    let n = 0;
    const bot = client(() => (n++ === 0 ? new Promise<Response>(() => {}) : Promise.resolve(Response.json({}))));
    const sent = burst(4, () => createMessage(bot, "1", "x"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(n).toBe(4);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await sent).map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled", "fulfilled"]);
  });

  test("routes without a limit are serialised once only", async () => {
    let active = 0;
    let most = 0;
    const bot = client(async () => {
      most = Math.max(most, ++active);
      await sleep(100);
      active--;
      return Response.json({});
    });
    const all = burst(20, () => getUser(bot, "1"));
    await vi.advanceTimersByTimeAsync(300);
    await all;
    expect(most).toBe(19);
    await Promise.all([burst(20, () => getUser(bot, "1")), vi.advanceTimersByTimeAsync(100)]);
    expect(most).toBe(20);
  });

  test("a window that ends after maxRateLimitWait throws at once, without sending", async () => {
    const discord = new Discord(5, 30_000);
    const bot = client(discord.fetch);
    const sent = burst(8, (i) => createMessage(bot, "1", String(i)));
    await vi.advanceTimersByTimeAsync(500);
    const results = await sent;
    expect(results.map((r) => r.status)).toEqual([...Array(5).fill("fulfilled"), ...Array(3).fill("rejected")]);
    expect((results[7] as PromiseRejectedResult).reason).toBeInstanceOf(RateLimitedError);
    expect(discord.log).toHaveLength(5);
  });

  test("a global 429 holds up the client's other buckets", async () => {
    const arrived: number[] = [];
    const start = Date.now();
    const bot = client(async () => {
      arrived.push(Date.now() - start);
      if (arrived.length === 1) return Response.json({ retry_after: 1, global: true }, { status: 429, headers: { "X-RateLimit-Global": "true" } });
      return Response.json({});
    });
    const first = getChannel(bot, "1");
    await vi.advanceTimersByTimeAsync(10);
    const second = getUser(bot, "2");
    await vi.advanceTimersByTimeAsync(1100);
    await Promise.all([first, second]);
    expect(arrived).toEqual([0, 1000, 1000]);
    // Another authorization has its own global limit.
    const error = Response.json({ retry_after: 30, global: true }, { status: 429 });
    const queue = [error];
    const transport = async () => queue.shift() ?? Response.json({});
    await expect(getUser(client(transport), "1")).rejects.toMatchObject({ global: true, retryAfter: 30 });
    await expect(getChannel(client(transport), "1")).rejects.toMatchObject({ name: "RateLimitedError", global: true });
    await expect(getChannel(new BotClient("other", { transport, logger: quiet }), "1")).resolves.toEqual({});
  });

  test("a 429 narrower than its bucket holds up only its own request", async () => {
    const headers = { "X-RateLimit-Bucket": "b", "X-RateLimit-Limit": "5", "X-RateLimit-Remaining": "4", "X-RateLimit-Reset": "99", "X-RateLimit-Reset-After": "5" };
    let renames = 0;
    const bot = client(async (request) => {
      const { name } = (await request.json()) as { name?: string };
      return name && renames++ === 0 ? Response.json({ retry_after: 1 }, { status: 429, headers }) : Response.json({}, { headers });
    });
    const rename = modifyChannel(bot, "1", { name: "x" });
    await vi.advanceTimersByTimeAsync(10);
    const before = Date.now();
    await modifyChannel(bot, "1", { topic: "x" });
    expect(Date.now()).toBe(before);
    await vi.advanceTimersByTimeAsync(1000);
    await rename;
    expect(renames).toBe(2);
  });

  test("a body that stalls after the headers times out", async () => {
    const bot = client(async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"id"')) })), { timeout: 500 });
    const sending = createMessage(bot, "1", "x").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(500);
    expect(await sending).toBeInstanceOf(RequestTimeoutError);
  });

  test("a body that breaks off is a TransportError, and gives its slot back", async () => {
    let n = 0;
    const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("terminated")) }));
    const bot = client(async () => (n++ === 0 ? broken() : Response.json({ id: "2" })));
    await expect(createMessage(bot, "1", "x")).rejects.toMatchObject({ name: "TransportError", message: "POST /channels/{channel_id}/messages: TypeError: terminated" });
    await expect(createMessage(bot, "1", "x")).resolves.toEqual({ id: "2" });
  });

  test("many short-lived buckets cost no more than a few", async () => {
    const discord = new Discord(5, 1000, () => 0);
    const bot = client(discord.fetch);
    for (let round = 0; round < 3; round++) {
      const sent = burst(1000, (i) => getMessages(bot, String(round * 1000 + i)));
      await vi.advanceTimersByTimeAsync(2000);
      expect((await sent).every((r) => r.status === "fulfilled")).toBe(true);
    }
    expect(discord.count(429)).toBe(0);
  });
});
