// `vite dev` with @cloudflare/vite-plugin, as in vite.config.ts: what a Tunnel exposes (ADR 0034).
// The tunnel is a URL nothing is asked of, and Discord a transport that fails.
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import composure from "@composurejs/vite";
import { TestKey } from "composurejs/testing";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const host = "bot-dev.example.com";
const key = await TestKey.generate();

describe("vite dev on workerd", { timeout: 60_000 }, () => {
  let server: ViteDevServer;
  beforeAll(async () => {
    const transport = async () => Promise.reject(new Error("no Discord in tests"));
    server = await createServer({
      root: fileURLToPath(new URL("..", import.meta.url)),
      configFile: false,
      logLevel: "error",
      plugins: [
        // Listed first, its routes are registered first.
        cloudflare({ inspectorPort: false, persistState: false, config: { vars: { DISCORD_PUBLIC_KEY: key.publicKey } } }),
        composure({ dev: { tunnel: { url: `https://${host}` }, transport } }),
      ],
      server: { port: 0, host: "127.0.0.1" },
    });
    await server.listen();
  }, 60_000);
  afterAll(() => server?.close());

  function status(method: string, path: string, headers: Record<string, string>): Promise<number | "dropped"> {
    const { port } = server.httpServer!.address() as AddressInfo;
    return new Promise((resolve) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => (res.resume(), resolve(res.statusCode!)));
      req.on("upgrade", (res, socket) => (socket.destroy(), resolve(res.statusCode!)));
      req.on("error", () => resolve("dropped"));
      req.end(method === "POST" ? "{}" : undefined);
    });
  }

  test("through the tunnel, the Worker answers Discord's endpoints, and nothing else is served", async () => {
    // What Repoint's probe waits for.
    expect(await status("POST", "/interactions", { host })).toBe(401);
    expect(await status("POST", "/events", { host })).toBe(401);
    for (const path of ["/cdn-cgi/local/explorer", "/cdn-cgi/local/explorer/api", "/cdn-cgi/local/scheduled", "/src/app.tsx?raw", "/package.json", "/"]) {
      expect([path, await status("GET", path, { host })]).toEqual([path, 404]);
      expect([path, await status("GET", path, { host: "localhost", "cf-connecting-ip": "203.0.113.9" })]).toEqual([path, 404]);
    }
    expect(await status("GET", "/", { host, connection: "Upgrade", upgrade: "websocket" })).toBe("dropped");
  });

  test("on this machine the explorer and the source are served", async () => {
    const local = { host: "localhost" };
    expect(await status("GET", "/cdn-cgi/local/explorer", local)).toBe(200);
    expect(await status("GET", "/src/app.tsx?raw", local)).toBe(200);
    expect(await status("POST", "/interactions", local)).toBe(401);
  });
});
