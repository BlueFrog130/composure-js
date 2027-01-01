// Running cloudflared for the Dev Loop's Tunnels (ADR 0031): started with no more of the environment
// than it needs, stopped with this process, and ready at its first registered connection.
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { DevLog } from "./dev-log.ts";

/** Starts cloudflared with these arguments and extra environment (tests swap in a stand-in). */
export type SpawnCloudflared = (args: string[], env: Record<string, string>) => ChildProcess;

/** Starts `binary` (from `resolveCloudflared`), its output piped. */
export const spawnCloudflared =
  (binary: string): SpawnCloudflared =>
  (args, env) =>
    spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });

/** How long cloudflared gets to stop before it is killed, in ms. */
const STOP_LIMIT = 5000;

/** A running cloudflared. */
interface Running {
  child: ChildProcess;
  /** Stops it. Resolves once it has exited. */
  close(): Promise<void>;
}

/** Starts cloudflared so that it stops with this process, or when `signal` aborts. */
export function startCloudflared(spawn: SpawnCloudflared, args: string[], env: Record<string, string> = {}, signal?: AbortSignal): Running {
  signal?.throwIfAborted();
  const child = spawn(args, env);
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    // It never started: there is no exit to wait for.
    child.once("error", () => resolve());
  });
  const close = async () => {
    child.kill();
    const force = setTimeout(() => child.kill("SIGKILL"), STOP_LIMIT);
    await exited;
    clearTimeout(force);
  };
  const kill = () => void child.kill();
  process.once("exit", kill);
  signal?.addEventListener("abort", close, { once: true });
  void exited.then(() => {
    process.off("exit", kill);
    signal?.removeEventListener("abort", close);
  });
  return { child, close };
}

/** `error` from a cloudflared that did not start, as what to do about it. */
export const startError = (error: NodeJS.ErrnoException): Error =>
  error.code === "ENOENT" ? new Error("cloudflared is not installed: install it, or set CLOUDFLARED_PATH") : error;

export interface ConnectOptions extends Pick<DevLog, "warn"> {
  spawn: SpawnCloudflared;
  args: string[];
  env?: Record<string, string>;
  /** What it runs, in messages: `the quick tunnel`, `tunnel bot-dev`. */
  name: string;
  /** Gets each line cloudflared logs, also once connected. */
  onLine(line: string): void;
  /** Aborted when the connect limit passes: cloudflared is stopped. */
  signal?: AbortSignal | undefined;
}

/**
 * Runs a tunnel. Resolves at cloudflared's first registered connection, and fails with its last
 * line if it exits before. Warns if it exits later, unless `close` stopped it.
 */
export async function connectCloudflared(options: ConnectOptions): Promise<Pick<Running, "close">> {
  const { name, signal } = options;
  const { child, close } = startCloudflared(options.spawn, options.args, options.env, signal);
  let state: "connecting" | "connected" | "closed" = "connecting";
  let last = "";
  await new Promise<void>((resolve, reject) => {
    const onLine = (line: string) => {
      last = line.trim() || last;
      options.onLine(line);
      if (state === "connecting" && line.includes("Registered tunnel connection")) {
        state = "connected";
        resolve();
      }
    };
    createInterface({ input: child.stdout! }).on("line", onLine);
    createInterface({ input: child.stderr! }).on("line", onLine);
    child.once("error", (error) => reject(startError(error)));
    // Its last lines can arrive after "exit"; "close" comes once they are read.
    child.once("close", (code) => {
      const line = last && `: ${last}`;
      if (signal?.aborted) reject(signal.reason as Error);
      else if (state === "connecting") reject(new Error(`cloudflared exited (${code}) before connecting ${name}${line}`));
      else if (state === "connected") options.warn(`cloudflared exited (${code}); ${name} is down${line}`);
    });
  });
  return {
    close: () => {
      state = "closed";
      return close();
    },
  };
}
