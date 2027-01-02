// The Default Server (ADR 0024): node:http in Web Request/Response, tracked Background Work,
// graceful shutdown, GET /health. Runs on Node and Bun. The bundle `server()` builds wraps
// the App in it (ADR 0025), unless its `entry` names a server entry of your own, which can import these.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { constants } from "node:os";
import { type App, type BindingsOf, createTracker, type Env, MAX_BODY_BYTES, type Tracker } from "composurejs";

/** Default time requests being answered and Background Work get to finish on shutdown (ADR 0007). */
export const SHUTDOWN_GRACE_MS = 30_000;

export interface ServeOptions<E extends Env> {
  /** Default `PORT` from the environment, else 3000 (also when `PORT` is empty); 0 picks a free port. */
  port?: number;
  hostname?: string;
  /** Env passed to the App. Default `process.env`. */
  env?: BindingsOf<E>;
  /**
   * How long shutdown waits for requests being answered and Background Work together, in ms.
   * Default 30s. Keep it under the time your platform gives a stopping process before it kills it
   * (Docker: 10s unless `--stop-timeout` says otherwise).
   */
  shutdownGrace?: number;
  /**
   * How long an idle connection stays open for the next request, in ms. Default: the runtime's, 5s.
   * Behind a proxy that reuses connections (a load balancer, nginx), set it above the proxy's own
   * idle timeout: otherwise the proxy can send an Interaction down a connection this server is
   * just closing, and Discord gets its 502.
   */
  keepAliveTimeout?: number;
  /** Close gracefully on SIGTERM/SIGINT. Default true. */
  handleSignals?: boolean;
  /** Path answering `GET` with 200 for health checks, or false. Default `/health`. */
  healthPath?: string | false;
}

export interface RunningServer {
  readonly server: Server;
  /** Where the server listens, e.g. `http://127.0.0.1:3000`. */
  readonly url: string;
  /** Tracks Background Work and the requests being answered. */
  readonly platform: Tracker;
  /**
   * Stops accepting connections, waits up to the grace period for the requests being answered and
   * Background Work, then closes every connection left. Never takes longer than that.
   */
  close(): Promise<void>;
}

/**
 * Serves an App over node:http. Resolves once listening, and rejects when it can't (the port is
 * taken, `PORT` is not a port). The App's Credentials are resolved at once, so a missing key is
 * logged at startup; the server stays up, and loads them again on the next request.
 */
export async function serve<E extends Env>(app: App<E>, options: ServeOptions<E> = {}): Promise<RunningServer> {
  const { port = portFromEnv(), hostname, env = process.env as BindingsOf<E>, shutdownGrace = SHUTDOWN_GRACE_MS, handleSignals = true, healthPath = "/health" } = options;
  const platform = createTracker();

  let closing: Promise<void> | undefined;

  const server = createServer((req, res) => {
    // Answering is tracked like Background Work, so shutdown has one thing to wait for.
    platform.waitUntil(new Promise((resolve) => res.once("close", resolve)));
    const answer = (response: Response) => {
      // A connection kept alive would bring more requests for as long as shutdown waits.
      if (closing) res.setHeader("connection", "close");
      return send(res, response);
    };
    const handle = async () => {
      if (healthPath && req.method === "GET" && req.url === healthPath) return answer(new Response("ok"));
      let request: Request | undefined;
      try {
        request = await toRequest(req);
      } catch {
        return answer(new Response("Bad Request", { status: 400 }));
      }
      return answer(request ? await app.fetch(request, env, platform) : new Response("Payload Too Large", { status: 413 }));
    };
    handle().catch(() => res.destroy());
  });
  if (options.keepAliveTimeout !== undefined) server.keepAliveTimeout = options.keepAliveTimeout;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
  // Not awaited: a slow secret store must not hold back `/health`. The first request shares the load.
  void app.checkCredentials(env);

  const close = () =>
    (closing ??= (async () => {
      server.close();
      if (!(await platform.settle(shutdownGrace))) {
        console.warn({ msg: "Shutdown's grace period is over; dropping requests and Background Work still running", pending: platform.pending, shutdownGrace });
      }
      // server.close() leaves open any connection whose request never came or is half sent, so its
      // callback could wait forever: it is not awaited, and nothing else is worth waiting for now.
      server.closeAllConnections();
    })());
  if (handleSignals) onShutdown(close);

  return { server, url: `http://${host}:${address.port}`, platform, close };
}

/** `PORT`, or 3000 when it is unset or empty. */
function portFromEnv(): number {
  const value = process.env.PORT?.trim();
  if (!value) return 3000;
  // listen() would take NaN for a random port, and name a bad number without saying where it is set.
  if (!/^\d+$/.test(value) || Number(value) > 65_535) throw new Error(`PORT must be a port number (0 to 65535), not ${JSON.stringify(value)}`);
  return Number(value);
}

/** The Web Request for `req`, or undefined when its body is over the cap. */
export async function toRequest(req: IncomingMessage): Promise<Request | undefined> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
  if (req.method === "GET" || req.method === "HEAD") return new Request(url, { method: req.method, headers });

  // Stop buffering past the cap, but keep draining so the response can be written.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) return undefined;
  return new Request(url, { method: req.method ?? "POST", headers, body: Buffer.concat(chunks) });
}

/** Writes a Web Response to a node:http response, with its `content-length`. */
export async function send(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => (headers[name] = value));
  const body = Buffer.from(await response.arrayBuffer());
  // Without it node:http sends the body chunked. A 204 or 304 must not have one.
  if (response.status !== 204 && response.status !== 304) headers["content-length"] ??= String(body.length);
  res.writeHead(response.status, headers);
  res.end(body);
}

/**
 * Runs `close` on the first SIGTERM or SIGINT, then re-raises the signal so the process ends
 * as it would have, or exits with its code where that is ignored. Returns a function removing the listeners.
 */
export function onShutdown(close: () => Promise<void>): () => void {
  const signals = ["SIGTERM", "SIGINT"] as const;
  const handler = (signal: NodeJS.Signals) => {
    remove();
    void close().finally(() => {
      process.kill(process.pid, signal);
      // As a container's first process (PID 1), a signal nobody handles is ignored, not fatal. With
      // listeners of your own left, ending the process is theirs to do.
      if (process.listenerCount(signal) === 0) process.exit(128 + constants.signals[signal]);
    });
  };
  const remove = () => signals.forEach((s) => process.off(s, handler));
  signals.forEach((s) => process.once(s, handler));
  return remove;
}

/** The App a module exports as `app` or default. */
export function appOf<A extends { fetch: unknown; definitions: unknown } = App<Env>>(module: Record<string, unknown>, file: string): A {
  const app = [module.app, module.default].find((v) => typeof (v as A | undefined)?.fetch === "function" && typeof (v as A).definitions === "function");
  if (!app) throw new Error(`${file} must export the App as \`app\` or as its default export`);
  return app as A;
}
