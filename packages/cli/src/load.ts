// Loads the bot's App through Vite, with @composurejs/vite applied, so its modules (and their
// Inline Handlers) compile exactly as in the build. Of the bot's Vite config only `resolve`,
// `define` and composure()'s `app` are read (ADR 0016): its other plugins are for serving and
// building, not for reading definitions.
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import composure, { findApp, importAppModule, type SourceConfig } from "@composurejs/vite";
import { appOf } from "@composurejs/vite/server";
import type { App } from "composurejs";
import { SyncError } from "composurejs/sync";
import { normalizePath } from "vite";

export type LoadedApp = Pick<App, "definitions">;

/**
 * The App `entry` (from `root`) exports as `app` or default. `config`: what changes how its modules
 * are read, from `readAppConfig` of `@composurejs/vite`. Default: none, in production mode.
 */
export async function loadApp(root: string, entry: string, config: SourceConfig = { root, mode: "production" }): Promise<LoadedApp> {
  const file = resolve(root, entry);
  if (!existsSync(file)) throw new SyncError(`${entry} does not exist; pass --app <file exporting the App>`);
  const module = await importAppModule(file, config, composure({ placement: false, handlerLock: false }));
  try {
    return appOf<App>(module, entry);
  } catch (error) {
    throw new SyncError((error as Error).message);
  }
}

/** `src/app.tsx`, `src/app.ts`, ...: the first that exists, as the plugin finds it. */
export function defaultEntry(root: string): string {
  return entryFrom(root, findApp(root));
}

/** An absolute module path as `--app` takes it: from `root`. */
export const entryFrom = (root: string, file: string) => normalizePath(relative(root, file));
