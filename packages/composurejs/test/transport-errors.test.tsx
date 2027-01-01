// What reaches a log when a REST request fails on the network. Runtimes put the request's URL,
// which holds the Interaction token, on the error: Bun as `path`, workerd in the message.
import { execFile, spawnSync } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { App, command, createLogger, type LogEntry, RequestTimeoutError, TransportError } from "composurejs";
import { InteractionClient } from "composurejs/rest";
import { answer, chatInput, MockTransport, recordLogs } from "composurejs/testing";

const TOKEN = "aW50ZXJhY3Rpb24tdG9rZW4";
const ROUTE = "POST /webhooks/{webhook_id}/{webhook_token}";

/** An error as `createLogger` writes it, in every format. */
function written(error: unknown): string {
  const lines: unknown[] = [];
  const original = console.error;
  console.error = (line: unknown) => void lines.push(line);
  try {
    for (const format of ["object", "json", "pretty"] as const) createLogger({ format }).error({ msg: "failed", error } satisfies LogEntry);
  } finally {
    console.error = original;
  }
  return lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n");
}

async function failWith(error: unknown): Promise<TransportError> {
  const client = new InteractionClient("1", "2", TOKEN, {
    transport: async () => {
      throw error;
    },
  });
  const thrown = await client.followup("hi").catch((e: unknown) => e);
  expect(thrown).toBeInstanceOf(TransportError);
  expect(written(thrown)).not.toContain(TOKEN);
  return thrown as TransportError;
}

describe("TransportError", () => {
  const url = `https://discord.com/api/v10/webhooks/1/${TOKEN}?wait=true`;

  test("keeps the route template, name, code and message, not the original error", async () => {
    // Bun's shape.
    const error = await failWith(Object.assign(new TypeError("ECONNREFUSED: Unable to connect."), { code: "ECONNREFUSED", path: url }));
    expect(error).toMatchObject({ name: "TransportError", route: ROUTE, code: "ECONNREFUSED", message: `${ROUTE}: TypeError: ECONNREFUSED: Unable to connect. (ECONNREFUSED)` });
    expect(error.cause).toBeUndefined();
    expect(Object.keys(error).sort()).toEqual(["code", "name", "route"]);
  });

  test("reads the code and message Node puts on the cause", async () => {
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND discord.com"), { code: "ENOTFOUND" });
    const error = await failWith(new TypeError("fetch failed", { cause }));
    expect(error.message).toBe(`${ROUTE}: TypeError: fetch failed: getaddrinfo ENOTFOUND discord.com (ENOTFOUND)`);
    expect(error.code).toBe("ENOTFOUND");
  });

  test("leaves out a message that may hold the URL or the token", async () => {
    // workerd's shape.
    expect((await failWith(new TypeError(`Too many redirects.${url}, ${url}`))).message).toBe(`${ROUTE}: TypeError`);
    expect((await failWith(new TypeError(`Invalid URL: /webhooks/1/${TOKEN}`))).message).toBe(`${ROUTE}: TypeError`);
    expect((await failWith(new Error("fetch failed", { cause: new Error(`webhook ${TOKEN} is gone`) }))).message).toBe(`${ROUTE}: Error: fetch failed`);
    expect((await failWith(Object.assign(new Error("no"), { code: url }))).code).toBeUndefined();
  });

  test("a Transport can throw anything", async () => {
    expect((await failWith(undefined)).message).toBe(`${ROUTE}: Error`);
    expect((await failWith(url)).message).toBe(`${ROUTE}: Error`);
    expect((await failWith({ name: url, message: 1 })).message).toBe(`${ROUTE}: Error`);
  });

  test("a Transport that rejects as soon as it is aborted is still a timeout", async () => {
    const client = new InteractionClient("1", "2", TOKEN, {
      timeout: 10,
      transport: (request) => new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(new Error(request.url)))),
    });
    const error = await client.followup("hi").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RequestTimeoutError);
    expect(error).toMatchObject({ route: ROUTE, timeout: 10 });
  });

  test("the pipeline's own entries never hold the token", async () => {
    const logs = recordLogs();
    const transport = new MockTransport();
    for (let i = 0; i < 8; i++) transport.fail(Object.assign(new TypeError("fetch failed"), { path: url, cause: new Error(url) }));
    const deferred = command({
      name: "slow",
      description: "S",
      handler: (c) =>
        c.defer(async () => {
          await c.client.followup("x");
          return "done";
        }),
    });
    const app = new App({ logger: logs.logger }).command(deferred);
    const payload = { ...chatInput("slow").build(), token: TOKEN };
    const res = await answer(app, { build: () => payload } as never, { transport });
    await res.settle();
    expect(logs.entries.filter((e) => (e.error as { name?: string } | undefined)?.name === "TransportError").length).toBeGreaterThan(0);
    expect(JSON.stringify(logs.entries)).not.toContain(TOKEN);
  });
});

describe("real network failures", { timeout: 30_000 }, () => {
  // Drops the connection before (`reset`) or within (`cut`) the response.
  const reset = createServer((socket) => socket.on("error", () => {}).once("data", () => socket.destroy()));
  const cut = createServer((socket) => socket.on("error", () => {}).once("data", () => cutOff(socket)));
  const cutOff = (socket: Socket) => {
    socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n{");
    setTimeout(() => socket.destroy(), 50);
  };
  const bases: string[] = [];
  beforeAll(async () => {
    for (const server of [reset, cut]) {
      await once(server.listen(0, "127.0.0.1"), "listening");
      bases.push(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    }
  });
  afterAll(() => {
    reset.close();
    cut.close();
  });

  test("Node", async () => {
    for (const apiBase of bases) {
      const error = await new InteractionClient("1", "2", TOKEN, { apiBase }).followup("hi").catch((e: unknown) => e);
      expect(error).toMatchObject({ name: "TransportError", route: ROUTE, code: "UND_ERR_SOCKET" });
      expect(written(error)).not.toContain(TOKEN);
    }
  });

  const hasBun = spawnSync("bun", ["--version"], { shell: process.platform === "win32" }).status === 0;
  test.skipIf(!hasBun)("Bun", async () => {
    const script = fileURLToPath(new URL("./transport-errors.bun.ts", import.meta.url));
    const { stdout } = await promisify(execFile)("bun", [script, TOKEN, ...bases]);
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(bases.length);
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ error: { name: "TransportError", route: ROUTE, code: "ECONNRESET" } });
    expect(stdout).not.toContain(TOKEN);
  });
});
