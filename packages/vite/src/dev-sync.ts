// dev Sync (ADR 0031, unchanged from 0017): in `vite dev`, the App's Commands are synced to the
// dev guild on start and after each source change. Independent of the Tunnel.
import type { Transport } from "composurejs";
import { BotClient, getCurrentApplication } from "composurejs/rest";
import { apply, isGuildId, plan, summary } from "composurejs/sync";
import type { Plugin, ViteDevServer } from "vite";
import { importAppModule } from "./app-module.ts";
import type { DevLog } from "./dev-log.ts";
import { appOf } from "./server.ts";

export interface DevSyncOptions extends DevLog {
  /** The guild Commands are synced to. */
  guild: string;
  /** `dev.application`: when set, the only application ever synced. */
  application: string | undefined;
  /** `DISCORD_TOKEN`: its application is the one synced. */
  token: string | undefined;
  /** Tests only: REST requests to Discord. */
  transport?: Transport | undefined;
  /** The module exporting the App. */
  appFile: string;
  /** A fresh `composure()` the App is loaded with. */
  plugin(): Plugin;
}

/** Debounces source changes into one Sync. */
const DEBOUNCE = 300;

/**
 * Starts dev Sync on a dev server: now, then after source changes. The Definitions are read
 * through Vite like the build (a Workers bot's App runs in workerd, out of reach), and sent only
 * when they differ from the last synced. A failure is logged; the server keeps running. Like
 * Repoint, it never touches an application other than `dev.application`.
 */
export function startDevSync(server: ViteDevServer, options: DevSyncOptions): void {
  const { guild, application, token, appFile, plugin, info, warn } = options;
  if (!isGuildId(guild)) return warn(`dev.guild "${guild}" is not a server id; no dev Sync.`);
  const rest = options.transport ? { transport: options.transport } : {};
  let applicationId: string | undefined;
  let refused = false;
  let last = "";
  let running: Promise<void> = Promise.resolve();
  const syncNow = () =>
    (running = running.then(async () => {
      if (refused) return;
      if (!token) return warn("dev Sync needs DISCORD_TOKEN (in .env.local).");
      try {
        // The token's application: runs are serialized, so this is fetched once.
        applicationId ??= (await getCurrentApplication(new BotClient(token, rest))).id;
        if (application && applicationId !== application) {
          // A production token in .env.local: said once, not after every change.
          refused = true;
          return warn(`dev.application (${application}) is not the token's application (${applicationId}); not syncing its Commands.`);
        }
        const config = { token, applicationId, scopes: {}, guild };
        const definitions = appOf(await importAppModule(appFile, server.config, plugin()), appFile).definitions();
        const key = JSON.stringify(definitions);
        if (key === last) return;
        const planned = await plan(definitions, config, rest);
        await apply(planned, config, rest);
        last = key;
        info(`dev Sync to guild ${guild}: ${summary(planned)}`);
        for (const note of planned.targets.flatMap((t) => t.notes)) info(`dev Sync: ${note}`);
      } catch (error) {
        warn(`dev Sync failed: ${(error as Error).message}`);
      }
    }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  server.watcher.on("change", (file) => {
    if (!/\.[cm]?[jt]sx?$/.test(file) || file.includes("node_modules")) return;
    clearTimeout(timer);
    timer = setTimeout(syncNow, DEBOUNCE);
  });
  server.httpServer?.once("close", () => clearTimeout(timer));
  void syncNow();
}
