// The Default Server's shutdown, as the process it is deployed as, on Node and on Bun: whatever a
// client does with its connection, SIGTERM ends the process within the grace period (1.5 s here),
// after the requests being answered and the Background Work that fit in it.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { chatInput, TestKey } from "composurejs/testing";
import { build, defaultServerConditions } from "vite";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

const key = await TestKey.generate();
const outDir = fileURLToPath(new URL("./.tmp/lifetime/", import.meta.url));

beforeAll(async () => {
  await build({
    configFile: false,
    logLevel: "error",
    root: fileURLToPath(new URL("..", import.meta.url)),
    build: {
      ssr: fileURLToPath(new URL("./fixtures/lifetime-server.ts", import.meta.url)),
      outDir,
      emptyOutDir: true,
      target: "node22",
      rolldownOptions: { output: { entryFileNames: "index.js", format: "es" } },
    },
    ssr: { noExternal: true, target: "node", resolve: { conditions: ["@composurejs/source", ...defaultServerConditions] } },
  });
}, 60_000);

const children: ChildProcess[] = [];
const sockets: Socket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

interface Running {
  port: number;
  /** Sends SIGTERM and waits for the process to end. */
  stop(): Promise<{ took: number; signal: NodeJS.Signals | null; output: string }>;
  output(): string;
}

async function start(runtime: string): Promise<Running> {
  const child = spawn(runtime, [`${outDir}index.js`], { env: { ...process.env, PORT: "0", DISCORD_PUBLIC_KEY: key.publicKey }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const ended = new Promise<NodeJS.Signals | null>((resolve) => child.once("close", (_, signal) => resolve(signal)));
  await expect.poll(() => output, { timeout: 10_000 }).toMatch(/listening http/);
  return {
    port: Number(/listening http:\/\/127\.0\.0\.1:(\d+)/.exec(output)![1]),
    output: () => output,
    async stop() {
      const since = Date.now();
      child.kill("SIGTERM");
      const signal = await ended;
      return { took: Date.now() - since, signal, output };
    },
  };
}

/** A connection that has sent `bytes`, kept open. */
async function open(port: number, bytes = ""): Promise<{ received(): string; closed: Promise<void> }> {
  const socket = connect(port, "127.0.0.1");
  sockets.push(socket);
  let received = "";
  socket.on("data", (chunk: Buffer) => (received += chunk.toString()));
  socket.on("error", () => {});
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  await new Promise<void>((resolve) => socket.once("connect", resolve));
  if (bytes) socket.write(bytes);
  return { received: () => received, closed };
}

/** Sends a signed Command and resolves with the answer's status, `connection` header and text. */
async function ask(port: number, name: string) {
  const body = JSON.stringify(chatInput(name).build());
  const headers = { "content-type": "application/json", ...(await key.sign(body)) };
  return new Promise<{ status: number; connection: string | undefined; content: string }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: "/interactions", method: "POST", headers }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => (text += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode!, connection: res.headers.connection, content: (JSON.parse(text) as { data: { content: string } }).data.content }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const HEALTH = "GET /health HTTP/1.1\r\nHost: bot\r\n\r\n";
const settled = () => new Promise((resolve) => setTimeout(resolve, 200));
const has = (runtime: string) => spawnSync(runtime, ["--version"]).status === 0;

// Windows has no SIGTERM: kill() there ends the process without running its listeners.
describe.skipIf(process.platform === "win32").each(["node", "bun"])("SIGTERM on %s", { timeout: 20_000 }, (runtime) => {
  const binary = runtime === "node" ? process.execPath : runtime;
  const check = test.skipIf(runtime === "bun" && !has("bun"));

  check("connections nobody uses hold nothing up: never used, kept alive, half a header", async () => {
    const server = await start(binary);
    const [unused, keptAlive, halfHeader] = await Promise.all([open(server.port), open(server.port, HEALTH), open(server.port, "POST /interactions HTTP/1.1\r\nHo")]);
    await settled();
    expect(keptAlive.received()).toContain("200 OK");
    const { took, signal } = await server.stop();
    await Promise.all([keptAlive.closed, halfHeader.closed]);
    // Bun accepts a connection at its first byte (TCP_DEFER_ACCEPT): it never had this one to close.
    if (runtime === "node") await unused.closed;
    expect(signal).toBe("SIGTERM");
    expect(took).toBeLessThan(1000);
  });

  check("a request whose body never arrives is dropped when the grace period is over", async () => {
    const server = await start(binary);
    const half = await open(server.port, "POST /interactions HTTP/1.1\r\nHost: bot\r\nContent-Length: 100\r\n\r\nabc");
    await settled();
    const { took, signal, output } = await server.stop();
    await half.closed;
    expect(signal).toBe("SIGTERM");
    expect(took).toBeGreaterThan(1300);
    expect(took).toBeLessThan(2500);
    expect(output).toContain("grace period is over");
  });

  check("a request being answered gets its answer, and its connection is closed", async () => {
    const server = await start(binary);
    const answer = ask(server.port, "slow");
    await settled();
    const { took, signal } = await server.stop();
    expect(await answer).toEqual({ status: 200, connection: "close", content: "answered" });
    expect(signal).toBe("SIGTERM");
    expect(took).toBeLessThan(1300);
  });

  check("Background Work finishes before the process ends, idle connections or not", async () => {
    const server = await start(binary);
    await open(server.port);
    expect((await ask(server.port, "work")).content).toBe("working");
    const { took, output } = await server.stop();
    expect(output).toContain("work finished");
    expect(output).not.toContain("grace period is over");
    expect(took).toBeLessThan(1300);
  });

  check("Background Work that outlives the grace period is dropped, and said to be", async () => {
    const server = await start(binary);
    expect((await ask(server.port, "stuck")).content).toBe("stuck");
    const { took, signal, output } = await server.stop();
    expect(signal).toBe("SIGTERM");
    expect(took).toBeGreaterThan(1300);
    expect(took).toBeLessThan(2500);
    expect(output).toMatch(/grace period is over.*pending: 1/s);
  });
});
