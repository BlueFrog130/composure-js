// What the plugin reads from the environment: Vite's env files for the mode, under the process
// environment. Settings never come from here (ADR 0031); the Dev Loop reads only these secrets.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { loadEnv } from "vite";

export interface EnvConfig {
  root: string;
  mode: string;
  envDir?: string | false | undefined;
}

type EnvRecord = Record<string, string | undefined>;

const envDirOf = ({ root, envDir }: EnvConfig) => (envDir === false ? root : (envDir ?? root));

/** Vite's env files for the mode (`.env.local`, ...), then the process environment over them. */
export function viteEnv(config: EnvConfig): EnvRecord {
  return { ...loadEnv(config.mode, envDirOf(config), ""), ...process.env };
}

/** One env file's variables; none when it is missing. */
function fileVars(dir: string, name: string): EnvRecord {
  const file = join(dir, name);
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
}

/** Vite's env files for a mode, the winning one first. */
const envFilesOf = (mode: string) => [`.env.${mode}.local`, `.env.${mode}`, ".env.local", ".env"];

/** A variable, and what sets it as messages name it: an env file, or `the environment`. */
export interface Variable {
  value: string;
  from: string;
}

/** The variable the first of `files` that sets it gives; undefined when that leaves it empty. */
function fromFiles(name: string, dir: string, files: string[]): Variable | undefined {
  for (const from of files) {
    const value = fileVars(dir, from)[name];
    if (value !== undefined) return value.trim() ? { value: value.trim(), from } : undefined;
  }
  return undefined;
}

/** `name` as {@link viteEnv} has it (`env`), with where it comes from: for messages that must say which of two places is wrong. */
export function findVariable(name: string, config: EnvConfig, env: EnvRecord = process.env): Variable | undefined {
  if (env[name] !== undefined) return env[name].trim() ? { value: env[name].trim(), from: "the environment" } : undefined;
  const set = fromFiles(name, envDirOf(config), envFilesOf(config.mode));
  // Vite's value, which has `$OTHER` expanded.
  return set && { value: loadEnv(config.mode, envDirOf(config), name)[name]?.trim() || set.value, from: set.from };
}

/** Whether the project is a Worker: it has a Wrangler config. */
export const isWorker = (root: string) => ["wrangler.jsonc", "wrangler.json", "wrangler.toml"].some((file) => existsSync(join(root, file)));

/**
 * `name` as the Worker sees it in `vite dev`: from `.dev.vars` alone when that exists, else from the
 * env files, and never from the shell (unless `CLOUDFLARE_INCLUDE_PROCESS_ENV` says so).
 */
export function findWorkerVariable(name: string, config: EnvConfig, env: EnvRecord = process.env): Variable | undefined {
  if (env.CLOUDFLARE_INCLUDE_PROCESS_ENV === "true") return findVariable(name, config, env);
  if (existsSync(join(config.root, ".dev.vars"))) return fromFiles(name, config.root, [".dev.vars"]);
  return fromFiles(name, config.root, [".env.local", ".env"]);
}

/** What is wrong with where the secrets are, for `vite dev`. `worker`: the App runs on workerd, which reads them on its own. */
export function envProblems(config: EnvConfig, worker: boolean, env: EnvRecord = process.env): string[] {
  const problems: string[] = [];
  // Vite loads `.env` in every mode, so a production token left there reaches `vite dev`.
  if (fileVars(envDirOf(config), ".env").DISCORD_TOKEN) {
    problems.push(".env sets DISCORD_TOKEN, and Vite loads .env in every mode: keep the Dev Application's secrets in .env.local and production's in .env.production.local.");
  }
  if (!worker) return problems;
  if (existsSync(join(config.root, ".dev.vars"))) {
    problems.push("The Worker reads .dev.vars and, because that file exists, not .env.local: move its variables to .env.local and delete it.");
  } else if (!findWorkerVariable("DISCORD_PUBLIC_KEY", config, env) && env.DISCORD_PUBLIC_KEY) {
    problems.push("DISCORD_PUBLIC_KEY is set only in the environment, which the Worker does not see in vite dev: put it in .env.local.");
  }
  return problems;
}

export interface Secrets {
  /** `DISCORD_TOKEN`: the Dev Application's bot token. */
  token?: string | undefined;
  /** `CLOUDFLARE_TUNNEL_TOKEN`: a named tunnel's token, instead of `cloudflared tunnel token <name>`. */
  tunnelToken?: string | undefined;
}

export function secretsOf(env: EnvRecord): Secrets {
  return {
    token: env.DISCORD_TOKEN?.trim() || undefined,
    tunnelToken: env.CLOUDFLARE_TUNNEL_TOKEN || undefined,
  };
}
