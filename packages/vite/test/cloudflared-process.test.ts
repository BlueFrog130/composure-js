// Running cloudflared (ADR 0031), against a stand-in script: what of the environment it gets, and
// that it stops when told to.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cloudflaredEnv, spawnCloudflared, startCloudflared } from "../src/cloudflared-process.ts";

describe("cloudflaredEnv", () => {
  test("keeps what cloudflared needs: paths, home, proxies, certificates, its own TUNNEL_ settings", () => {
    const needed = {
      PATH: "/usr/bin",
      HOME: "/home/dev",
      TMPDIR: "/tmp",
      HTTPS_PROXY: "http://proxy:3128",
      no_proxy: "localhost",
      SSL_CERT_FILE: "/etc/ca.pem",
      TUNNEL_TRANSPORT_PROTOCOL: "http2",
    };
    expect(cloudflaredEnv(needed)).toEqual(needed);
  });

  test("drops everything else, secrets above all", () => {
    expect(
      cloudflaredEnv({
        DISCORD_TOKEN: "t",
        DISCORD_PUBLIC_KEY: "k",
        DATABASE_URL: "postgres://u:p@db",
        CLOUDFLARE_TUNNEL_TOKEN: "t",
        TUNNEL_TOKEN: "t",
        NODE_OPTIONS: "--inspect",
        HOME: undefined,
      }),
    ).toEqual({});
  });

  test("Windows names its variables in any case", () => {
    const needed = { Path: "C:\\Windows", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\dev", LocalAppData: "C:\\x", TEMP: "C:\\t" };
    expect(cloudflaredEnv(needed)).toEqual(needed);
  });
});

// A script with a shebang stands in for the binary.
describe.skipIf(process.platform === "win32")("a running cloudflared", () => {
  function script(body: string): string {
    const file = join(mkdtempSync(join(tmpdir(), "composure-cloudflared-")), "cloudflared");
    writeFileSync(file, `#!${process.execPath}\n${body}`);
    chmodSync(file, 0o755);
    return file;
  }
  const outputOf = (child: ReturnType<typeof startCloudflared>["child"]) =>
    new Promise<string>((resolve) => {
      let out = "";
      child.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.once("close", () => resolve(out));
    });

  afterEach(() => vi.unstubAllEnvs());

  test("gets the minimal environment and the variables it is started with", async () => {
    vi.stubEnv("DISCORD_TOKEN", "secret");
    const { child } = startCloudflared(spawnCloudflared(script("console.log(JSON.stringify(process.env))")), ["tunnel"], { TUNNEL_TOKEN: "tunnel-token" });
    const env = JSON.parse(await outputOf(child)) as Record<string, string>;
    expect(env.TUNNEL_TOKEN).toBe("tunnel-token");
    expect(env.PATH).toBe(process.env.PATH);
    expect(env).not.toHaveProperty("DISCORD_TOKEN");
  });

  test("stops when its signal aborts, and no longer holds an exit listener", async () => {
    const before = process.listenerCount("exit");
    const controller = new AbortController();
    const { child } = startCloudflared(spawnCloudflared(script("setInterval(() => {}, 1000)")), [], {}, controller.signal);
    expect(process.listenerCount("exit")).toBe(before + 1);
    const exited = outputOf(child);
    controller.abort();
    await exited;
    expect(child.signalCode).toBe("SIGTERM");
    expect(process.listenerCount("exit")).toBe(before);
  });
});
