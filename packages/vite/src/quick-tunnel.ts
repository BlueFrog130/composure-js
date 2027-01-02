// The quick tunnel (`dev.tunnel: "quick"`, the default): a cloudflared quick tunnel on
// trycloudflare.com (ADR 0031). Its hostname is published 1–3 s after cloudflared registers a
// connection, and any recursive lookup before that caches NXDOMAIN for 60 s, at Discord too. So it
// is ready only once the zone's authoritative nameservers answer with an A record, and it returns
// that IP as `address` for Repoint's probe: nothing looks the hostname up recursively before then.
import { Resolver, resolve4, resolveNs } from "node:dns/promises";
import { connectCloudflared, type SpawnCloudflared } from "./cloudflared-process.ts";
import type { DevLog } from "./dev-log.ts";
import { CONNECT_LIMIT, sleep, StageError, withinLimit } from "./stage.ts";
import type { Tunnel } from "./tunnel.ts";

/** The DNS the quick tunnel asks (tests script it). */
export interface QuickTunnelDns {
  /** Recursive: a zone's nameservers' names. */
  resolveNs(zone: string): Promise<string[]>;
  /** Recursive: a nameserver's addresses. Never asked for the tunnel's hostname. */
  resolve4(host: string): Promise<string[]>;
  /** `host`'s A records, asked of these nameservers directly. */
  resolve4At(servers: string[], host: string): Promise<string[]>;
}

const systemDns: QuickTunnelDns = {
  resolveNs,
  resolve4,
  resolve4At: (servers, host) => {
    const resolver = new Resolver({ timeout: 2000, tries: 1 });
    resolver.setServers(servers);
    return resolver.resolve4(host);
  },
};

/** The authoritative nameservers must publish the hostname within this. */
const DNS_LIMIT = 60_000;
/** How often they are asked. */
const DNS_INTERVAL = 1000;

export interface QuickTunnelOptions extends Pick<DevLog, "warn"> {
  /** The local port `vite dev` listens on. */
  port: number;
  /** Starts cloudflared with the resolved binary (tests swap in a stand-in). */
  spawn: SpawnCloudflared;
  dns?: QuickTunnelDns | undefined;
  /** Tests: the stages' limits and how often DNS is asked, in ms. */
  connectLimit?: number;
  dnsLimit?: number;
  interval?: number;
}

/**
 * Resolves once the tunnel is connected and its hostname published, with `address`. Fails with a
 * {@link StageError}: `tunnel` (no registered connection), `dns` (no authoritative A record).
 */
export async function startQuickTunnel(options: QuickTunnelOptions): Promise<Tunnel> {
  const { port, warn, dns = systemDns, interval = DNS_INTERVAL } = options;
  let url: string | undefined;
  const { close } = await withinLimit("tunnel", options.connectLimit ?? CONNECT_LIMIT, "registered connection from cloudflared", (observe, signal) =>
    connectCloudflared({
      spawn: options.spawn,
      args: ["tunnel", "--no-autoupdate", "--url", `http://localhost:${port}`],
      name: "the quick tunnel",
      warn,
      signal,
      onLine: (line) => {
        if (line.trim()) observe(line.trim());
        url ??= /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(line)?.[0];
      },
    }),
  );

  try {
    // cloudflared prints the URL it was given, then connects.
    if (!url) throw new StageError("tunnel", "cloudflared connected without printing its trycloudflare.com URL");
    const host = new URL(url).hostname;
    const zone = host.slice(host.indexOf(".") + 1);
    const address = await withinLimit("dns", options.dnsLimit ?? DNS_LIMIT, `A record for ${host} from ${zone}'s nameservers`, async (observe, signal) => {
      let servers: string[] | undefined;
      while (!signal.aborted) {
        try {
          servers ??= await nameservers(dns, zone);
          const [ip] = await dns.resolve4At(servers, host);
          if (ip) return ip;
          observe("no A record");
        } catch (error) {
          observe(describeDnsError(error));
        }
        await sleep(interval);
      }
      throw signal.reason;
    });
    return { url, address, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** The addresses of `zone`'s nameservers: an NS lookup, then each name's addresses. */
async function nameservers(dns: QuickTunnelDns, zone: string): Promise<string[]> {
  const names = await dns.resolveNs(zone);
  const addresses = (await Promise.all(names.map((name) => dns.resolve4(name).catch(() => [])))).flat();
  if (addresses.length === 0) throw new Error(`no address for ${zone}'s nameservers (${names.join(", ")})`);
  return addresses;
}

function describeDnsError(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  return code ?? message;
}
