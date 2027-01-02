import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

import { build as runBuild, type ConfigEnv, normalizePath, type Plugin, type ResolvedConfig, type UserConfig } from "vite";
import composure, { SERVER_ENTRY, server } from "../src/index.ts";

const build: ConfigEnv = { command: "build", mode: "production" };
const serve: ConfigEnv = { command: "serve", mode: "development" };
const config = (plugin: Plugin, user: UserConfig, env: ConfigEnv) => (plugin.config as (c: UserConfig, e: ConfigEnv) => UserConfig | undefined)(user, env);
const resolveWith = (plugin: Plugin, plugins: Plugin[]) =>
  (plugin.configResolved as (c: ResolvedConfig) => void)({ root: normalizePath(resolve("/proj")), command: "build", plugins } as unknown as ResolvedConfig);

describe("server()", () => {
  test("builds the Default Server, or your own entry, into a self-contained SSR bundle for Node and Bun", () => {
    expect(config(server(), {}, build)).toMatchObject({
      build: { ssr: true, outDir: "dist", target: "node22", rolldownOptions: { input: SERVER_ENTRY, output: { entryFileNames: "index.js" }, external: [/^bun(:|$)/] } },
      ssr: { noExternal: true, target: "node" },
    });
    const own = config(server({ entry: "server.ts", outDir: "out" }), {}, build);
    expect(own).toMatchObject({ build: { ssr: "server.ts", outDir: "out" } });
    expect(own?.build?.rolldownOptions).not.toHaveProperty("input");
  });

  test("the Default Server's entry serves composure()'s App module", () => {
    const host = composure({ app: "src/bot.ts" });
    const plugin = server();
    resolveWith(host, [host, plugin]);
    resolveWith(plugin, [host, plugin]);
    const id = (plugin.resolveId as (id: string) => string | undefined)(SERVER_ENTRY);
    expect(id).toBe(`\0${SERVER_ENTRY}`);
    const code = (plugin.load as (id: string) => string)(id!);
    expect(code).toMatch(/^import \* as module from ".*\/proj\/src\/bot\.ts"$/m);
    expect(code).toContain(`import { appOf, serve } from "@composurejs/vite/server"`);
    expect(code).toContain(`await serve(appOf(module, "src/bot.ts"))`);
    expect((plugin.resolveId as (id: string) => string | undefined)("./other.ts")).toBeUndefined();
  });

  test("needs composure() for the App module", () => {
    expect(() => resolveWith(server(), [server()])).toThrow("plugins: [composure(), server()]");
  });

  test("dev serves the App itself; composure() alone leaves the build and dev server to other plugins", async () => {
    expect(config(server(), {}, serve)).toEqual({ appType: "custom" });
    // composure() only lets the tunnel's host past Vite's host check, and only with the Dev Loop on.
    expect(await config(composure({ dev: {} }), { plugins: [{ name: "platform" }] }, build)).toBeUndefined();
    expect(await config(composure(), {}, serve)).toBeUndefined();
    expect(await config(composure({ dev: {} }), {}, serve)).toEqual({ server: { allowedHosts: [".trycloudflare.com"] } });
    expect(await config(composure({ dev: { tunnel: false } }), {}, serve)).toBeUndefined();
    expect(await config(composure({ dev: { tunnel: async () => ({ url: "https://x.example.com", close: async () => {} }) } }), {}, serve)).toBeUndefined();
    expect(await config(composure({ dev: { tunnel: { url: "https://bot-dev.example.com" } } }), {}, serve)).toEqual({ server: { allowedHosts: ["bot-dev.example.com"] } });
    expect(await config(composure({ dev: { tunnel: { name: "bot-dev", hostname: "dev.example.com" } } }), {}, serve)).toEqual({ server: { allowedHosts: ["dev.example.com"] } });
  });
});

describe("vite build", () => {
  const root = fileURLToPath(new URL("./.tmp/build/", import.meta.url));
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  /** Builds a bot whose files are `files`; resolves to the error, or undefined when it builds. */
  async function failure(files: Record<string, string>, plugins: Plugin[]): Promise<string | undefined> {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(`${root}${name}`), { recursive: true });
      writeFileSync(`${root}${name}`, content);
    }
    mkdirSync(root, { recursive: true });
    return runBuild({ root, configFile: false, logLevel: "silent", plugins, build: { write: false } }).then(
      () => undefined,
      (error: Error) => error.message,
    );
  }
  const app = `import { App } from "composurejs"\n`;

  test("composure() alone says which plugin to add, unless the config says what to build", async () => {
    expect(await failure({ "src/app.ts": `${app}export const app = new App()` }, [composure()])).toContain(
      'Add server() from "@composurejs/vite" (Node, Bun) or cloudflare() from "@cloudflare/vite-plugin"',
    );
    expect(await failure({}, [composure(), { name: "mine", config: () => ({ build: { ssr: "src/app.ts" } }) }])).toBeUndefined();
  });

  test("server() fails when the App's module is missing, or does not export it", async () => {
    const plugins = () => [composure(), server()];
    expect(await failure({}, plugins())).toContain("src/app.tsx does not exist. Export the App from it, or name the module that does");
    expect(await failure({ "src/app.ts": `${app}export const bot = new App()` }, plugins())).toContain(
      "src/app.ts must export the App as `app` or as its default export; it exports bot",
    );
    for (const source of ["export const app = new App()", "export default new App()", `export * from "./bot.ts"`]) {
      expect([source, await failure({ "src/app.ts": app + source, "src/bot.ts": `${app}export const app = new App()` }, plugins())]).toEqual([source, undefined]);
    }
  });
});
