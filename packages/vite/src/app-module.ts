// Where the App is and how Sync imports it, shared by the plugin, dev Sync and @composurejs/cli, so
// they cannot disagree (ADR 0016).
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfigFromFile, normalizePath, type Plugin, type PluginOption, runnerImport, type UserConfig } from "vite";
import type { ComposureApi } from "./index.ts";

/** The composure() plugin's name, by which its `api` is found. */
export const PLUGIN_NAME = "composurejs";

const APP_FILES = ["src/app.tsx", "src/app.ts", "src/index.tsx", "src/index.ts"];

/** The module exporting the App, absolute: `app` (from `root`), else the first of `src/app.tsx`, `src/app.ts`, `src/index.tsx`, `src/index.ts` that exists. */
export function findApp(root: string, app?: string): string {
  return normalizePath(resolve(root, app ?? APP_FILES.find((f) => existsSync(resolve(root, f))) ?? APP_FILES[0]!));
}

/** What of a Vite config changes how the App's modules are read. */
export interface SourceConfig {
  root: string;
  mode: string;
  resolve?: NonNullable<UserConfig["resolve"]>;
  define?: NonNullable<UserConfig["define"]>;
}

/** {@link SourceConfig} of a user's or a resolved config. Of `resolve`, only how sources are found: conditions and externals belong to the environment the App is built for. */
export function sourceConfig({ root, mode, resolve: from = {}, define }: SourceConfig): SourceConfig {
  const keys = ["alias", "dedupe", "extensions", "preserveSymlinks", "tsconfigPaths"] as const;
  const picked = Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));
  return { root, mode, resolve: picked, ...(define && { define }) };
}

/** What Sync takes from the bot's Vite config. */
export interface AppConfig extends SourceConfig {
  /** The App module, absolute, as `composure()` finds it in the build. */
  appFile: string;
  /** `composure({ dev })`, as given. */
  dev?: ComposureApi["dev"];
  /** Why the Vite config could not be loaded; the rest is then the defaults. */
  error?: Error;
}

/**
 * Reads the Vite config in `root` for Sync: `root`, `resolve`, `define` and `composure({ app })`.
 * Its plugins are only looked at, never run: theirs are for serving and building the bot, and may
 * start workerd. A config that cannot be loaded gives the defaults and says so in `error`.
 */
export async function readAppConfig(root: string, mode: string): Promise<AppConfig> {
  try {
    // "build": Sync publishes what a deploy ships. Silent, because Vite would log the error itself.
    const config = (await loadConfigFromFile({ command: "build", mode }, undefined, root, "silent"))?.config ?? {};
    const projectRoot = resolve(root, config.root ?? "");
    const api = await findPlugin(config.plugins);
    return { ...sourceConfig({ ...config, root: projectRoot, mode }), appFile: findApp(projectRoot, api?.app), dev: api?.dev };
  } catch (error) {
    return { root, mode, appFile: findApp(root), error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/** composure()'s `api` among a config's plugins. */
async function findPlugin(option: PluginOption | undefined): Promise<ComposureApi | undefined> {
  return ((await flatPlugins(option)).find((plugin) => plugin.name === PLUGIN_NAME) as Plugin<ComposureApi> | undefined)?.api;
}

/** A config's plugins, which nest in arrays and promises. */
export async function flatPlugins(option: PluginOption | undefined): Promise<Plugin[]> {
  const plugin = await option;
  if (!plugin) return [];
  return Array.isArray(plugin) ? (await Promise.all(plugin.map(flatPlugins))).flat() : [plugin as Plugin];
}

/** Imports the App's module in this process, compiled by `plugin`: a fresh `composure()`. */
export async function importAppModule(file: string, config: SourceConfig, plugin: Plugin): Promise<Record<string, unknown>> {
  const { module } = await runnerImport<Record<string, unknown>>(file, { ...sourceConfig(config), plugins: [plugin], logLevel: "error" });
  return module;
}
