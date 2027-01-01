import { request as httpRequest, Server } from "node:http";
import { App } from "composurejs";
import { recordLogs } from "composurejs/testing";
import { afterEach, describe, expect, test, vi } from "vitest";
import { env, regressionApp, replayFixtures } from "../../composurejs/test/replay.ts";
import { onShutdown, type RunningServer, serve } from "../src/server.ts";

replayFixtures("default server", async (request) => {
  const server = await serve(regressionApp, { port: 0, hostname: "127.0.0.1", env, handleSignals: false });
  try {
    return await overHttp(new URL(new URL(request.url).pathname, server.url), request);
  } finally {
    await server.close();
  }
});

// node:http rather than fetch: fetch refuses "bad ports" (6666, ...) that port 0 can hand out.
async function overHttp(url: URL, request: Request): Promise<Response> {
  const body = request.method === "GET" ? undefined : Buffer.from(await request.arrayBuffer());
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: request.method, headers: Object.fromEntries(request.headers) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode!, headers: res.headers as Record<string, string> })),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("serve", () => {
  const running: RunningServer[] = [];
  const start = async (app: App, options: Parameters<typeof serve>[1] = {}) => {
    const server = await serve(app, { port: 0, hostname: "127.0.0.1", env, handleSignals: false, ...options });
    running.push(server);
    return server;
  };
  const get = (server: RunningServer, path: string) => overHttp(new URL(path, server.url), new Request(new URL(path, "http://bot.test")));
  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(running.splice(0).map((server) => server.close()));
  });

  test("answers GET /health, or the path named, or none", async () => {
    const health = await get(await start(new App()), "/health");
    expect([health.status, await health.text()]).toEqual([200, "ok"]);
    expect((await get(await start(new App(), { healthPath: "/healthz" }), "/healthz")).status).toBe(200);
    expect((await get(await start(new App(), { healthPath: false }), "/health")).status).not.toBe(200);
  });

  test("sends content-length, not a chunked body", async () => {
    const { headers } = await get(await start(new App()), "/health");
    expect([headers.get("content-length"), headers.get("transfer-encoding")]).toEqual(["2", null]);
  });

  test("rejects when the port is taken", async () => {
    const { port } = new URL((await start(new App())).url);
    await expect(start(new App(), { port: Number(port) })).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  test("an empty PORT is 3000; an invalid one is named", async () => {
    // Stops at listen(): a test must not depend on port 3000 being free.
    const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server, ...args: unknown[]) {
      this.emit("error", new Error(`listen ${String(args[0])}`));
      return this;
    });
    try {
      for (const [value, port] of [
        ["", 3000],
        [" ", 3000],
        [undefined, 3000],
        ["8080\n", 8080],
      ] as const) {
        vi.stubEnv("PORT", value);
        await expect(serve(new App(), { handleSignals: false })).rejects.toThrow(`listen ${port}`);
      }
      for (const value of ["http", "-1", "70000", "3000.5"]) {
        vi.stubEnv("PORT", value);
        await expect(serve(new App(), { handleSignals: false })).rejects.toThrow(`PORT must be a port number (0 to 65535), not "${value}"`);
      }
    } finally {
      listen.mockRestore();
    }
  });

  test("keepAliveTimeout is the server's", async () => {
    expect((await start(new App(), { keepAliveTimeout: 75_000 })).server.keepAliveTimeout).toBe(75_000);
    expect((await start(new App())).server.keepAliveTimeout).toBe(5000);
  });

  test("a missing or malformed public key is logged at startup, by name, and the server stays up", async () => {
    for (const [value, problem] of [
      [undefined, "DISCORD_PUBLIC_KEY is not set"],
      ["abc", "DISCORD_PUBLIC_KEY is not a public key"],
    ] as const) {
      const { logger, entries } = recordLogs();
      const data = vi.fn(() => undefined);
      const server = await start(new App({ logger, data }), { env: { DISCORD_PUBLIC_KEY: value } });
      await expect.poll(() => entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ level: "error", error: { message: expect.stringContaining(problem) } });
      expect((await get(server, "/health")).status).toBe(200);
      expect(data).not.toHaveBeenCalled();
    }
  });
});

describe("onShutdown", () => {
  test("closes first, then raises the signal again, and exits if that did not end the process (PID 1 in a container)", async () => {
    const done: string[] = [];
    vi.spyOn(process, "kill").mockImplementation((_, signal) => (done.push(`kill ${signal}`), true));
    vi.spyOn(process, "exit").mockImplementation((code) => void done.push(`exit ${code}`) as never);
    const remove = onShutdown(async () => void done.push("closed"));
    try {
      process.emit("SIGTERM", "SIGTERM");
      process.emit("SIGTERM", "SIGTERM");
      await expect.poll(() => done).toEqual(["closed", "kill SIGTERM", "exit 143"]);
    } finally {
      remove();
      vi.restoreAllMocks();
    }
  });
});
