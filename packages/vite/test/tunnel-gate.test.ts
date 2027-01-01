// The Tunnel Gate on a bare HTTP server, driven with raw requests: clients normalize what an
// attacker would not. test/dev.test.ts runs it in `vite dev`.
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { gateTunnel, isRemote } from "../src/tunnel-gate.ts";

describe("isRemote", () => {
  test.each(["localhost", "LOCALHOST:5173", "bot.localhost:5173", "127.0.0.1:5173", "127.1.2.3", "[::1]", "[::1]:5173"])("%s is this machine", (host) => {
    expect(isRemote({ host })).toBe(false);
  });

  test.each([
    "x.trycloudflare.com",
    "localhost.evil.com",
    "evil-localhost",
    "evil.com:localhost",
    "localhost:5173.evil.com",
    "localhost:",
    "localhost.",
    "127.0.0.1.nip.io",
    "user@localhost",
    "[::2]",
    "::1",
    "0.0.0.0",
    "192.168.1.5:5173",
    "localhost\nevil",
    "",
    undefined,
  ])("%j is not", (host) => {
    expect(isRemote({ host })).toBe(true);
  });

  test.each(["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded", "via", "cf-connecting-ip", "cf-ray"])(
    "a request with %s was forwarded",
    (name) => {
      expect(isRemote({ host: "localhost:5173", [name]: "" })).toBe(true);
    },
  );

  test("HTTP/2's :authority counts, and a loopback Host does not excuse another one", () => {
    expect(isRemote({ ":authority": "localhost:5173" })).toBe(false);
    expect(isRemote({ ":authority": "bot.example.com", host: "localhost" })).toBe(true);
  });
});

describe("gateTunnel", () => {
  let server: Server;
  let reached: string[] = [];
  const paths = new Set(["/interactions", "/events"]);

  beforeAll(async () => {
    // Listeners both before and after the gate, as Vite and other plugins add them.
    server = createServer();
    server.on("upgrade", (_req, socket) => (reached.push("upgrade"), socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n")));
    gateTunnel(server, paths);
    server.prependListener("request", (req, res) => (reached.push(`${req.method} ${req.url}`), res.writeHead(200).end()));
    server.on("connect", (_req, socket) => (reached.push("connect"), socket.end()));
    await once(server.listen(0, "127.0.0.1"), "listening");
  });
  afterAll(() => void server.close());
  beforeEach(() => void (reached = []));

  /** Sends `lines` as they are; the final answer's status, or 0 for a connection dropped without one. */
  async function raw(...lines: string[]): Promise<number> {
    const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
    let answer = "";
    socket.on("data", (data: Buffer) => (answer += data.toString()));
    socket.on("error", () => {});
    socket.write(`${lines.join("\r\n")}\r\nConnection: close\r\n\r\n`);
    await once(socket, "close");
    return Number(answer.match(/^HTTP\/1\.1 (?!100)(\d+)/m)?.[1] ?? 0);
  }
  const remote = "Host: bot.example.com";

  test("lets a remote POST to an allowed path through, with or without a query", async () => {
    expect(await raw("POST /interactions HTTP/1.1", remote)).toBe(200);
    expect(await raw("POST /events?a=1 HTTP/1.1", remote)).toBe(200);
    expect(reached).toEqual(["POST /interactions", "POST /events?a=1"]);
  });

  test.each([
    "GET /interactions",
    "HEAD /events",
    "OPTIONS /interactions",
    "post /interactions",
    "GET /src/app.tsx?raw",
    "GET /@fs/etc/passwd",
    "GET /cdn-cgi/local/explorer",
    "POST /",
    "POST /src/app.tsx",
    "POST /interactions/",
    "POST /interactions/../src/app.tsx",
    "POST //interactions",
    "POST /%69nteractions",
    "POST /interactions%2f..%2fsrc",
    "POST /interactions%3Fraw",
    "POST /interactions;x",
    "POST /interactions#x",
    "POST /INTERACTIONS",
    "POST ?/interactions",
    "POST http://localhost/interactions",
    "POST http://localhost/src/app.tsx?/interactions",
  ])("refuses a remote %s", async (line) => {
    // Node's parser refuses some of them itself (400), before any listener.
    expect([400, 404]).toContain(await raw(`${line} HTTP/1.1`, remote));
    expect(reached).toEqual([]);
  });

  test("refuses a request without a Host, or with a forwarding header in any case", async () => {
    expect(await raw("GET /package.json HTTP/1.0")).toBe(404);
    expect(await raw("GET /package.json HTTP/1.1", "Host: localhost", "X-FORWARDED-For: 1.2.3.4")).toBe(404);
    expect(await raw("GET /package.json HTTP/1.1", remote, "Expect: 100-continue")).toBe(404);
    expect(reached).toEqual([]);
  });

  test("drops a remote upgrade and CONNECT, without an answer", async () => {
    const upgrade = ["Connection: Upgrade", "Upgrade: websocket"];
    expect(await raw("GET / HTTP/1.1", remote, ...upgrade)).toBe(0);
    expect(await raw("POST /interactions HTTP/1.1", remote, ...upgrade)).toBe(0);
    expect(await raw("GET / HTTP/1.1", "Host: localhost", "CF-Connecting-IP: 1.2.3.4", ...upgrade)).toBe(0);
    expect(await raw("CONNECT localhost:80 HTTP/1.1", remote)).toBe(0);
    expect(reached).toEqual([]);
  });

  test("leaves this machine's requests alone", async () => {
    expect(await raw("GET /src/app.tsx HTTP/1.1", "Host: localhost:5173")).toBe(200);
    expect(await raw("GET / HTTP/1.1", "Host: localhost:5173", "Connection: Upgrade", "Upgrade: websocket")).toBe(101);
    expect(reached).toEqual(["GET /src/app.tsx", "upgrade"]);
  });

  test("reports the first refused POST, once, and reads `paths` per request", async () => {
    const other = createServer((_req, res) => res.end());
    const own = new Set(["/interactions"]);
    let reports = 0;
    gateTunnel(other, own, () => reports++);
    await once(other.listen(0, "127.0.0.1"), "listening");
    const post = (path: string) =>
      new Promise<string>((resolve) => {
        const socket = connect((other.address() as AddressInfo).port, "127.0.0.1");
        socket.once("data", (data: Buffer) => (socket.destroy(), resolve(data.toString().split(" ")[1]!)));
        socket.write(`POST ${path} HTTP/1.1\r\n${remote}\r\n\r\n`);
      });
    try {
      expect([await post("/hooks"), await post("/hooks"), reports]).toEqual(["404", "404", 1]);
      own.add("/hooks");
      expect(await post("/hooks")).toBe("200");
    } finally {
      other.close();
    }
  });
});
