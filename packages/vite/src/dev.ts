// The Dev Loop (ADR 0031): in `vite dev`, checks the credentials, opens the Tunnel, points the Dev
// Application's endpoint at it (Repoint), and syncs Commands to the dev guild on start and whenever the code changes.
// Serving the App is another plugin's: `server()`, or `@cloudflare/vite-plugin`.
import type { AddressInfo } from "node:net";
import type { Transport } from "composurejs";
import type { Plugin, ViteDevServer } from "vite";
import { applicationReader, checkCredentials } from "./dev-application.ts";
import { devLog } from "./dev-log.ts";
import { startDevSync } from "./dev-sync.ts";
import { envProblems, findVariable, findWorkerVariable, isWorker, secretsOf, viteEnv } from "./env.ts";
import { ENDPOINT_FIELDS, repoint } from "./repoint.ts";
import { describeFailure, elapsed } from "./stage.ts";
import { gateTunnel } from "./tunnel-gate.ts";
import { type Tunnel, tunnelFor, type TunnelOption } from "./tunnel.ts";

/**
 * The Dev Loop's settings, all here: nothing is read from the environment but the secrets
 * `DISCORD_TOKEN`, `DISCORD_PUBLIC_KEY` and `CLOUDFLARE_TUNNEL_TOKEN` (Vite's env files for the
 * mode, e.g. `.env.local`, under the process environment).
 */
export interface DevOptions {
  /**
   * The Dev Application's id: the only application whose interactions endpoint is pointed at the
   * tunnel, and only when it is `DISCORD_TOKEN`'s. Unset: the URL to set by hand is printed.
   */
  application?: string;
  /** dev Sync's guild: Commands are synced there on start and on every change. Unset: no dev Sync. */
  guild?: string;
  /** Which tunnel to open. Default `"quick"`. See {@link TunnelOption}. */
  tunnel?: TunnelOption;
  /**
   * The App's `eventsPath`, when it sets one. Through the tunnel `vite dev` answers only POSTs to
   * `/interactions` and this path (ADR 0034). Default `/events`.
   */
  eventsPath?: string;
  /** Tests only: REST requests to Discord. Under Vitest the Dev Loop runs only with this set. */
  transport?: Transport;
}

/** What the Dev Loop needs to know of the plugin that runs it. */
export interface DevLoopApp {
  /** The module exporting the App. */
  appFile: string;
  /** Makes the plugin dev Sync loads the App with. */
  hoist(): Plugin;
  /** Gives the App a variable its env files lack; undefined when `server()` does not serve it. */
  provide: ((name: string, value: string) => void) | undefined;
}

/** Sets the credentials check, the Tunnel, Repoint and dev Sync up on a dev server. */
export function setupDevLoop(server: ViteDevServer, dev: DevOptions, { appFile, hoist, provide }: DevLoopApp): void {
  const { config } = server;
  const log = devLog(config.logger);
  const secrets = secretsOf(viteEnv(config));
  const { token } = secrets;
  const worker = !provide && isWorker(config.root);
  for (const problem of envProblems(config, worker)) log.warn(problem);

  const readApplication = token ? applicationReader(token, { ...log, transport: dev.transport }) : undefined;
  if (dev.guild) startDevSync(server, { ...log, guild: dev.guild, application: dev.application, token, readApplication, transport: dev.transport, appFile, plugin: hoist });

  /** The token's application, its public key checked; undefined without a token or `dev.application`. */
  const checked = async () => {
    if (!readApplication || !dev.application) return undefined;
    return checkCredentials({
      ...log,
      application: dev.application,
      readApplication,
      tokenFrom: findVariable("DISCORD_TOKEN", config)?.from ?? "the environment",
      publicKey: (worker ? findWorkerVariable : findVariable)("DISCORD_PUBLIC_KEY", config),
      provide: provide && ((key) => provide("DISCORD_PUBLIC_KEY", key)),
    });
  };
  const failed = (error: unknown) => log.warn(describeFailure(error));

  const setup = tunnelFor(dev.tunnel);
  if (!setup) return void checked().catch(failed);
  const endpoints = [...Object.values(ENDPOINT_FIELDS), dev.eventsPath ?? "/events"];
  const paths = new Set(endpoints);
  // Without an httpServer (Vite's middleware mode) no tunnel is opened either.
  if (server.httpServer) {
    gateTunnel(server.httpServer, paths, () =>
      log.warn(`refused a POST through the tunnel: only ${endpoints.join(" and ")} are served there. Set dev.eventsPath if the App sets eventsPath.`),
    );
  }
  let tunnel: Tunnel | undefined;
  let closed = false;
  // Only once the server listens: the tunnel needs its port, and Discord PINGs a new endpoint.
  server.httpServer?.once("listening", () => {
    const since = Date.now();
    void (async () => {
      const { port } = server.httpServer!.address() as AddressInfo;
      const me = await checked();
      if (closed) return;
      tunnel = await setup.open({ ...log, port, root: config.root, tunnelToken: secrets.tunnelToken });
      if (closed) return void tunnel.close();
      // Repoint sends Discord to paths under the tunnel's URL, which may have a path of its own.
      const prefix = new URL(tunnel.url).pathname.replace(/\/$/, "");
      if (prefix) for (const path of endpoints) paths.add(prefix + path);
      log.info(`tunnel connected ${tunnel.url} (${elapsed(since)})`);
      await repoint({ ...log, tunnel, application: dev.application, token, me, transport: dev.transport, since });
    })().catch(failed);
  });
  server.httpServer?.once("close", () => {
    closed = true;
    void tunnel?.close();
  });
}
