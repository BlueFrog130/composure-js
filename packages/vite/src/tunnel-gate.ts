// The Tunnel Gate (ADR 0034): while the Dev Loop has a Tunnel, requests from outside this machine
// reach the App's two endpoints and nothing else of `vite dev`, which serves the project's source.
import type { EventEmitter } from "node:events";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

/** `localhost`, `*.localhost`, 127.0.0.0/8 and `[::1]`, with or without a port. */
const LOOPBACK = /^(?:(?:[a-z\d-]+\.)*localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i;
/** Headers a proxy adds: a tunnel may send `Host: localhost`, as ngrok and cloudflared can be told to. */
const FORWARDED = /^(?:forwarded|via|x-real-ip|x-forwarded-.*|cf-.*)$/;

/**
 * Whether a request may come from outside this machine: its Host is not loopback or missing, or a
 * proxy forwarded it. A tunnel that forwards raw TCP leaves no such trace, so it is not recognized.
 */
export function isRemote(headers: IncomingHttpHeaders): boolean {
  // HTTP/2 (`server.https`) has `:authority`, with or without a Host.
  const hosts = [headers.host, headers[":authority"]].filter((host) => host !== undefined);
  return hosts.length === 0 || !hosts.every((host) => LOOPBACK.test(String(host))) || Object.keys(headers).some((name) => FORWARDED.test(name));
}

/**
 * Gates `server`: a remote request passes only as a POST to one of `paths`, read per request;
 * anything else gets a 404, and a remote WebSocket or CONNECT is dropped. `onRefusedPost` is called
 * at the first POST refused, which may be Discord's.
 *
 * It wraps `emit`, so it runs before every middleware and listener, Vite's own and other plugins'
 * (`@cloudflare/vite-plugin`'s explorer, HMR), whatever their order in the config.
 */
export function gateTunnel(server: EventEmitter, paths: ReadonlySet<string>, onRefusedPost: () => void = () => {}): void {
  // The raw path, whole: an encoded or doubled slash, a dot segment or an absolute URL never matches.
  const allowed = (req: IncomingMessage) => req.method === "POST" && paths.has(req.url!.split("?", 1)[0]!);
  let warned = false;
  const emit = server.emit;
  server.emit = function (this: EventEmitter, event: string | symbol, ...args: unknown[]): boolean {
    const [req, out] = args as [IncomingMessage, ServerResponse | Duplex];
    switch (event) {
      case "request":
      case "checkContinue":
      case "checkExpectation":
        if (!isRemote(req.headers) || allowed(req)) break;
        if (req.method === "POST" && !warned) {
          warned = true;
          onRefusedPost();
        }
        (out as ServerResponse).writeHead(404, { "content-type": "text/plain" }).end("Not Found: outside this machine, vite dev answers only Discord's endpoints.");
        return true;
      case "upgrade":
      case "connect":
        if (!isRemote(req.headers)) break;
        (out as Duplex).destroy();
        return true;
    }
    return emit.call(this, event, ...args);
  };
}
