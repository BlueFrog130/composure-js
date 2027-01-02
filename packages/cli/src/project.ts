// What every command reads of the bot's project: its env files for the mode, and its App through
// its Vite config (ADR 0016).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { type AppConfig, readAppConfig } from "@composurejs/vite";
import { SCOPE_VAR_PREFIX } from "composurejs/sync";
import { loadEnv } from "vite";
import type { Io } from "./cli.ts";
import { entryFrom } from "./load.ts";
import type { Ui } from "./ui.ts";

export type EnvRecord = Record<string, string | undefined>;

export const ENV_HELP = `
Environment (the process env wins over the root's env files, which Vite loads for --mode):
  DISCORD_TOKEN                   the bot token
  DISCORD_APPLICATION_ID          the application id (default: read from the token)
  ${SCOPE_VAR_PREFIX}<NAME>        guild ids for Commands with scope "<name>", comma-separated

Env files:
  .env.local                      the Dev Application's secrets (sync it with --mode development)
  .env.production.local           production's; read in production mode only (the default),
                                  where it wins over .env.local`;

/** The env file a mode's secrets belong in. */
export const secretsFile = (mode: string) => (mode === "development" ? ".env.local" : `.env.${mode}.local`);

/** The environment the commands read: the process env, over the root's env files. */
export const readEnv = (root: string, mode: string, io: Io): EnvRecord => (io.readEnvFiles === false ? io.env : projectEnv(root, mode, io.env, io.ui));

/**
 * The process env over the root's .env files for the mode, as Vite loads them (ADR 0031). Outside
 * development mode, warns when DISCORD_TOKEN is the Dev Application's, from `.env.local`.
 */
function projectEnv(root: string, mode: string, env: EnvRecord, ui: Ui): EnvRecord {
  const merged = { ...loadEnv(mode, root, ""), ...env };
  const modeFile = `.env.${mode}.local`;
  const fromLocal = merged.DISCORD_TOKEN && !env.DISCORD_TOKEN && !envFile(root, modeFile).DISCORD_TOKEN && merged.DISCORD_TOKEN === envFile(root, ".env.local").DISCORD_TOKEN;
  if (mode !== "development" && fromLocal) {
    ui.warn(`DISCORD_TOKEN comes from .env.local, the Dev Application's: set ${mode}'s in ${modeFile} or the environment, or pass --mode development.`);
  }
  return merged;
}

/** One env file's variables; none when it is missing. */
function envFile(root: string, name: string): EnvRecord {
  const file = join(root, name);
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
}

/** Reads the Vite config; `entry` is the App's module, as `--app` takes it. A config that cannot be loaded is a warning. */
export async function readSource({ root, mode, app }: { root: string; mode: string; app?: string | undefined }, ui: Ui): Promise<{ source: AppConfig; entry: string }> {
  // As `vite build` would, unless development is asked for: import.meta.env.DEV decides what some Apps list.
  process.env.NODE_ENV ??= mode === "development" ? "development" : "production";
  const source = await readAppConfig(root, mode);
  if (source.error) ui.warn(`The Vite config could not be loaded, so its resolve, define and composure({ app }) are not used: ${source.error.message}`);
  return { source, entry: app ?? entryFrom(root, source.appFile) };
}
