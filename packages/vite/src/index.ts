import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { checkPlacement } from "composurejs/placement";
import type { Plugin, UserConfig } from "vite";
import { findApp, flatPlugins, PLUGIN_NAME } from "./app-module.ts";
import { type DevOptions, setupDevLoop } from "./dev.ts";
import { devLog } from "./dev-log.ts";
import { describeBreaks, diffLock, type HandlerLock, inCi, LOCK_FILE, lockOf, readLock, writeLock } from "./lock.ts";
import { HandlerTransformError, loadModule, parseModule, relativePath, type ShippedHandler, transformHandlers } from "./transform.ts";
import { tunnelFor } from "./tunnel.ts";

export interface ComposureOptions {
  /** The module exporting the App as `app` or default. Default: `src/app.tsx`, `src/app.ts`, ... */
  app?: string;
  /** Modules to transform. Default: JS/TS/JSX/TSX outside node_modules. */
  include?: RegExp;
  /**
   * Warn, in `vite dev` and `vite build`, about a built-in tag written directly inside a parent
   * Discord does not allow it in (`<Button>` inside `<Container>`; ADR 0023). Render throws on
   * these either way. Default true.
   */
  placement?: boolean;
  /**
   * The Dev Loop in `vite dev` (ADR 0031): the Tunnel, the Dev Application's endpoint, and dev
   * Sync. Unset: no Dev Loop. See {@link DevOptions}.
   */
  dev?: DevOptions;
  /**
   * The Handler Lock (ADR 0029), `composure.handlers.json` at the root: `vite build` records every
   * handler id and warns about ids it drops; with `CI` set it fails instead and writes nothing;
   * `vite dev` warns. Default true.
   */
  handlerLock?: boolean;
}

/** What `server()` and Sync read from `composure()`. */
export interface ComposureApi {
  /** The `app` option as given, readable before the config is resolved. */
  app: string | undefined;
  /** The App module, absolute, once the config is resolved. */
  appFile(): string;
  /** The `dev` option as given. */
  dev: DevOptions | undefined;
  /** In `vite dev`, what the Dev Loop found out for the App: `server()` serves it with these over its env. */
  devVars: Record<string, string>;
}

/** The name of `server()`'s plugin. */
const SERVER_PLUGIN = "composurejs:server";

const ALONE =
  'composure() only compiles the App; the plugin next to it serves and builds it. Add server() from "@composurejs/vite" (Node, Bun) or cloudflare() from "@cloudflare/vite-plugin" (Workers) to plugins.';

/** Whether the config says what to build without a plugin's help. */
function hasInput({ root = ".", build, environments, builder }: UserConfig): boolean {
  return Boolean(build?.ssr || build?.lib || build?.rolldownOptions?.input || build?.rollupOptions?.input || environments || builder) || existsSync(resolve(root, "index.html"));
}

/** Line from 1, column from 0. */
function lineColumn(code: string, pos: number): { line: number; column: number } {
  const before = code.slice(0, pos);
  const lineStart = before.lastIndexOf("\n") + 1;
  return { line: before.split("\n").length, column: pos - lineStart };
}

/**
 * The composurejs Vite plugin, required to build a bot. Hoists Inline Handlers (`onClick={(c) => ..}`)
 * to module scope with stable ids, so each `custom_id` carries only what the handler captures
 * (ADR 0015), and runs the Dev Loop in `vite dev`. What the build produces is up to the other
 * plugins: `server()` for Node and Bun, `cloudflare()` from `@cloudflare/vite-plugin` for Workers.
 */
export default function composure(options: ComposureOptions = {}): Plugin<ComposureApi> {
  const include = options.include ?? /\.[cm]?[jt]sx?$/;
  const { placement = true, handlerLock = true } = options;
  let root: string | undefined;
  let appFile = "";
  let command: "build" | "serve" = "serve";
  let lockFile = "";
  // Per environment, the handlers each module ships (a module transformed again replaces its own).
  const shipped = new Map<string, Map<string, ShippedHandler[]>>();
  let devLock: HandlerLock | undefined;
  const devWarned = new Set<string>();
  const devVars: Record<string, string> = {};
  let alone = false;
  return {
    name: PLUGIN_NAME,
    // Before Oxc compiles TS and JSX, so hoisted handlers are copied as written.
    enforce: "pre",
    api: { app: options.app, appFile: () => appFile, dev: options.dev, devVars },

    async config(config, env) {
      // Only our own plugin is known by name: any other may be the one that builds the bot (ADR 0025).
      alone = (await flatPlugins(config.plugins)).every((plugin) => plugin.name === PLUGIN_NAME);
      // Vite would ask for an index.html.
      if (alone && env.command === "build" && !hasInput(config)) throw new Error(ALONE);
      // Vite's host check lets exactly the tunnel's host through.
      if (env.command !== "serve" || !options.dev) return undefined;
      const allowedHosts = tunnelFor(options.dev.tunnel)?.allowedHosts;
      return allowedHosts ? { server: { allowedHosts } } : undefined;
    },

    // The dep scanner compiles a module with `import.meta.glob` without tsconfig, so its JSX would
    // import react/jsx-dev-runtime: name the runtime, unless the config already sets the scanner's JSX.
    configEnvironment(_name, config) {
      if (config.optimizeDeps?.rolldownOptions?.transform?.jsx !== undefined) return undefined;
      return { optimizeDeps: { rolldownOptions: { transform: { jsx: { importSource: "composurejs" } } } } };
    },

    configResolved(config) {
      root = config.root;
      command = config.command;
      lockFile = resolve(root, LOCK_FILE);
      appFile = findApp(root, options.app);
      // A restarted server finds out again: the env files may have changed.
      for (const name of Object.keys(devVars)) delete devVars[name];
    },

    configureServer(server) {
      if (alone && server.httpServer && !process.env.VITEST) devLog(server.config.logger).warn(ALONE);
      // Under Vitest only with an injected transport: a test run must never reach Discord with the
      // developer's real token, whichever Vite config it loaded.
      if (!options.dev || (process.env.VITEST && !options.dev.transport)) return;
      const served = server.config.plugins.some((plugin) => plugin.name === SERVER_PLUGIN);
      setupDevLoop(server, options.dev, {
        appFile,
        hoist: () => composure({ include, placement: false, handlerLock: false }),
        provide: served ? (name, value) => void (devVars[name] = value) : undefined,
      });
    },

    transform(code, id) {
      const file = id.split("?")[0]!;
      if (!include.test(file) || /[\\/]node_modules[\\/]/.test(file)) return undefined;
      let parsed: ReturnType<typeof parseModule> | null = null;
      const parse = () => (parsed === null ? (parsed = parseModule(code, file)) : parsed);
      // A module that imports nothing from composurejs can still misplace a function component's tags.
      if (placement && (file.endsWith("x") || code.includes("composurejs")) && /<[A-Za-z]/.test(code)) {
        const program = parse();
        const followed: string[] = [];
        const load = (path: string) => {
          const loaded = loadModule(path);
          if (loaded) followed.push(path);
          return loaded;
        };
        const problems = program ? checkPlacement(program, { file, load }) : [];
        // vite dev: an edit to a module a function component came from checks this one again.
        for (const path of followed) this.addWatchFile(path);
        // `vite build` prints only the message, so it carries the position (`vite dev` adds a frame).
        for (const { message, node } of problems) {
          const { line, column } = lineColumn(code, node.start);
          this.warn({ message: `${relativePath(file, root)}:${line}:${column + 1}: ${message}`, pos: node.start });
        }
      }
      let result: ReturnType<typeof transformHandlers>;
      try {
        result = transformHandlers(code, file, root === undefined ? {} : { root }, parse);
      } catch (error) {
        if (error instanceof HandlerTransformError) this.error({ message: error.message, pos: error.pos });
        throw error;
      }
      if (handlerLock) {
        const handlers = result?.handlers ?? [];
        if (command === "build") {
          const env = this.environment?.name ?? "build";
          if (!shipped.has(env)) shipped.set(env, new Map());
          shipped.get(env)!.set(file, handlers);
        } else if (!process.env.VITEST) {
          // vite dev: warn when an edit drops a locked handler of this module.
          devLock ??= readLock(lockFile) ?? {};
          const prefix = `${relativePath(file, root)}: `;
          const ids = new Set(handlers.map((h) => h.id));
          const gone = Object.entries(devLock).filter(([id, h]) => h.where.startsWith(prefix) && !ids.has(id));
          const key = gone.map(([id]) => id).join();
          if (gone.length > 0 && !devWarned.has(key)) {
            devWarned.add(key);
            this.warn(
              `${relativePath(file, root)}: ${gone.length} handler${gone.length === 1 ? "" : "s"} in ${LOCK_FILE} no longer here (${gone.map(([id, h]) => `${id} in ${h.where.slice(prefix.length)}`).join(", ")}); buttons already sent with ${gone.length === 1 ? "it" : "them"} will answer "This message is outdated.". Use named() for messages meant to last.`,
            );
          }
        }
      }
      return result;
    },

    buildEnd(error) {
      if (!handlerLock || command !== "build" || error) return;
      const modules = shipped.get(this.environment?.name ?? "build");
      const current = lockOf([...(modules?.values() ?? [])].flat());
      // An environment without the App (no handlers at all) says nothing about the lock.
      if (Object.keys(current).length === 0) return;
      const locked = readLock(lockFile);
      const ci = inCi();
      if (!locked) {
        if (ci) this.warn(`No ${LOCK_FILE}: run vite build locally and commit it, so CI can catch handler ids a deploy would drop (ADR 0029).`);
        else if (writeLock(lockFile, current)) this.info(`wrote ${LOCK_FILE} (${Object.keys(current).length} handlers): commit it`);
        return;
      }
      const diff = diffLock(locked, current);
      const breaks = describeBreaks(diff, locked, current);
      if (ci) {
        if (breaks) {
          this.error(
            `Buttons already sent would answer "This message is outdated.": these handlers changed since ${LOCK_FILE}:\n${breaks}\nIf that is intended, run vite build locally and commit the updated ${LOCK_FILE}; to keep them working, give them fixed ids with named().`,
          );
        }
        if (diff.added.length > 0)
          this.warn(`${LOCK_FILE} is missing ${diff.added.length} new handler${diff.added.length === 1 ? "" : "s"}: run vite build locally and commit it.`);
        return;
      }
      if (breaks) {
        this.warn(
          `Buttons already sent with these handlers will answer "This message is outdated." (${LOCK_FILE} updated; review it before committing):\n${breaks}\nTo keep them working, give them fixed ids with named().`,
        );
      }
      writeLock(lockFile, current);
    },
  };
}

export { composure, HandlerTransformError, transformHandlers };
export { type AppConfig, findApp, importAppModule, readAppConfig, type SourceConfig } from "./app-module.ts";
export { type EnvConfig, envProblems, findVariable, findWorkerVariable, isWorker, type Variable } from "./env.ts";
export { server, SERVER_ENTRY, type ServerOptions } from "./server-plugin.ts";
export type { DevOptions } from "./dev.ts";
export type { NamedTunnelOption, Tunnel, TunnelOption, UrlTunnelOption } from "./tunnel.ts";
export { LOCK_FILE, type HandlerLock, type LockedHandler } from "./lock.ts";
