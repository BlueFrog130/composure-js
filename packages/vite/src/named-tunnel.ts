// A named Cloudflare Tunnel (`dev.tunnel: { name, hostname }`, ADR 0031): `cloudflared tunnel run`
// with the tunnel's token, from `CLOUDFLARE_TUNNEL_TOKEN` or else `cloudflared tunnel token <name>`
// (after `cloudflared tunnel login`).
import { connectCloudflared, type SpawnCloudflared, startCloudflared, startError } from "./cloudflared-process.ts";
import type { DevLog } from "./dev-log.ts";
import type { Tunnel } from "./tunnel.ts";

export interface NamedTunnelOptions extends Pick<DevLog, "warn"> {
  /** The tunnel's name, to fetch its token with. */
  name: string;
  /** The public hostname the tunnel routes to this server. */
  hostname: string;
  /** The local port `vite dev` listens on. */
  port: number;
  /** The tunnel's token (`CLOUDFLARE_TUNNEL_TOKEN`; Cloudflare dashboard → the tunnel → install command); skips the fetch. */
  token?: string | undefined;
  /** Starts the resolved cloudflared (tests swap in a stand-in). */
  spawn: SpawnCloudflared;
  /** Gets each line cloudflared logs while connecting. */
  observe?: ((line: string) => void) | undefined;
  /** Aborted when the connect limit passes: cloudflared is stopped. */
  signal?: AbortSignal | undefined;
}

/** Resolves once cloudflared has registered a connection; warns when the tunnel routes `hostname` elsewhere. */
export async function startNamedTunnel(options: NamedTunnelOptions): Promise<Tunnel> {
  const { name, port, warn, spawn, signal } = options;
  const url = `https://${options.hostname}`;
  const token = options.token ?? (await tunnelToken(spawn, name, signal));
  const { close } = await connectCloudflared({
    spawn,
    args: ["tunnel", "--no-autoupdate", "--url", `http://localhost:${port}`, "run"],
    // The token goes through the environment: an argument would show in the process list.
    env: { TUNNEL_TOKEN: token },
    name: `tunnel ${name}`,
    warn,
    signal,
    onLine: (line) => {
      if (line.trim()) options.observe?.(line.trim());
      // A dashboard-managed tunnel's routes win over --url: check they reach this server.
      const config = /Updated to new configuration config="((?:[^"\\]|\\.)*)"/.exec(line);
      if (!config) return;
      try {
        const { ingress } = JSON.parse(JSON.parse(`"${config[1]}"`) as string) as { ingress?: IngressRule[] };
        const problem = routeProblem(ingress ?? [], url, port);
        if (problem) warn(`tunnel ${name} ${problem}: change the route in the Cloudflare dashboard (Networks → Tunnels), or vite's server.port.`);
      } catch {
        // An unexpected log format: nothing to check.
      }
    },
  });
  return { url, close };
}

export interface IngressRule {
  hostname?: string;
  service: string;
}

/** What is wrong with how the tunnel's routes reach `url`'s host, if anything. */
export function routeProblem(ingress: IngressRule[], url: string, port: number): string | undefined {
  if (ingress.length === 0) return undefined;
  const host = new URL(url).hostname;
  const rule = ingress.find((r) => r.hostname === host || (r.hostname?.startsWith("*.") && host.endsWith(r.hostname.slice(1))));
  if (!rule) return `has no route for ${host} (${ingress.map((r) => r.hostname ?? "*").join(", ")})`;
  let target: URL;
  try {
    target = new URL(rule.service);
  } catch {
    return `routes ${host} to ${rule.service}, not to this server`;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname);
  const targetPort = Number(target.port || (target.protocol === "https:" ? 443 : 80));
  return local && targetPort === port ? undefined : `routes ${host} to ${rule.service}, but vite dev listens on http://localhost:${port}`;
}

function tunnelToken(spawn: SpawnCloudflared, name: string, signal: AbortSignal | undefined): Promise<string> {
  const { child } = startCloudflared(spawn, ["tunnel", "token", name], {}, signal);
  return new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr!.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.once("error", (error) => reject(startError(error)));
    child.once("close", (code) => {
      if (code === 0 && out.trim()) return resolve(out.trim());
      const reason = err.trim().split("\n").at(-1) || `exit ${code}`;
      reject(new Error(`cloudflared tunnel token ${name} failed (${reason}): run \`cloudflared tunnel login\`, or set CLOUDFLARE_TUNNEL_TOKEN`));
    });
  });
}
