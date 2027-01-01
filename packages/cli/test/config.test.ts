// What Sync takes from the bot's Vite config, in throwaway projects that resolve the workspace's
// built packages, as a bot would.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { MockTransport } from "composurejs/testing";
import { main } from "../src/cli.ts";
import { recordingUi } from "../src/ui.ts";

const APP_ID = "1052322265397739523";

let root: string;
function project(files: Record<string, string>): void {
  root = fileURLToPath(new URL(`./.tmp/${Math.random().toString(36).slice(2)}/`, import.meta.url));
  for (const [name, source] of Object.entries({ "package.json": `{ "type": "module" }`, ...files })) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), source);
  }
}
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** An App with one Command, named and described by these expressions. */
const appWith = (name: string, description = `"D"`, imports = "") => `import { App, command } from "composurejs"
${imports}
export const app = new App().command(command({ name: ${name}, description: ${description}, handler: () => "hi" }))
`;

async function sync(...args: string[]) {
  const ui = recordingUi();
  const transport = new MockTransport().reply(200, []);
  const env = { DISCORD_TOKEN: "t", DISCORD_APPLICATION_ID: APP_ID };
  const status = await main(["sync", "--root", root, "--yes", ...args], { env, ui, out() {}, err() {}, transport: transport.fetch, readEnvFiles: false });
  const sent = transport.requests.find((r) => r.method === "PUT")?.json as { name: string; description: string }[] | undefined;
  return { status, lines: ui.lines, command: sent?.[0], warnings: ui.lines.filter((l) => l.startsWith("warn: ")) };
}

describe("composure sync and the Vite config", { timeout: 30_000 }, () => {
  test("an App using an alias, a define and composure({ app }) syncs; no plugin hook runs", async () => {
    project({
      "vite.config.ts": `import composure from "@composurejs/vite"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
const never = () => { throw new Error("a plugin's hook ran") }
export default defineConfig(({ mode, command }) => ({
  plugins: [
    { name: "platform", config: never, configResolved: never, buildStart: never, resolveId: never, load: never, transform: never },
    Promise.resolve([false, [composure({ app: "src/bot.ts" })]]),
  ],
  resolve: { alias: { "@lib": fileURLToPath(new URL("./lib", import.meta.url)) } },
  define: { __NAME__: JSON.stringify("defined"), __FOR__: JSON.stringify(command + " " + mode) },
}))
`,
      "lib/text.ts": `export const description: string = "From an alias, for "`,
      "src/bot.ts": appWith("__NAME__", "description + __FOR__", `import { description } from "@lib/text"`),
      // What the CLI would load without the config.
      "src/app.ts": appWith(`"wrong"`),
    });
    const run = await sync();
    expect(run.warnings).toEqual([]);
    expect(run.lines).toContain("step: Loaded src/bot.ts: 1 Command");
    expect(run.command).toMatchObject({ name: "defined", description: "From an alias, for build production" });
    expect((await sync("--mode", "staging")).command?.description).toBe("From an alias, for build staging");
  });

  test("--app wins over composure({ app })", async () => {
    project({
      "vite.config.ts": `import composure from "@composurejs/vite"\nexport default { plugins: [composure({ app: "src/bot.ts" })], define: { __NAME__: '"defined"' } }`,
      "src/bot.ts": appWith(`"wrong"`),
      "src/other.ts": appWith("__NAME__"),
    });
    expect((await sync("--app", "src/other.ts")).command?.name).toBe("defined");
  });

  test("the config's root is where the App is looked for, as in the build", async () => {
    project({ "vite.config.ts": `export default { root: "bot" }`, "bot/src/app.ts": appWith(`"nested"`) });
    const run = await sync();
    expect(run.lines).toContain("step: Loaded bot/src/app.ts: 1 Command");
    expect(run.command?.name).toBe("nested");
  });

  test("the App sees --mode", async () => {
    project({ "src/app.ts": appWith(`"m"`, "import.meta.env.MODE") });
    expect((await sync()).command?.description).toBe("production");
    expect((await sync("--mode", "staging")).command?.description).toBe("staging");
  });

  test("a config that cannot be loaded is said, and the defaults are used", async () => {
    project({ "vite.config.ts": `throw new Error("no such secret")`, "src/app.ts": appWith(`"plain"`) });
    const run = await sync();
    expect(run.warnings).toEqual(["warn: The Vite config could not be loaded, so its resolve, define and composure({ app }) are not used: no such secret"]);
    expect(run.status).toBe(0);
    expect(run.command?.name).toBe("plain");
  });
});

describe("the composure executable", { timeout: 30_000 }, () => {
  /** Runs the built executable on a pipe read slowly, so what it wrote last is still queued when it ends. */
  function execute(env: Record<string, string>): Promise<{ status: number | null; output: string }> {
    const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bin, "sync", "--root", root, "--dry-run"], {
        env: { PATH: process.env.PATH!, DISCORD_TOKEN: "t", DISCORD_APPLICATION_ID: APP_ID, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => (child.kill("SIGKILL"), reject(new Error("still running after 20 s"))), 20_000);
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        child.stdout.pause();
        setTimeout(() => child.stdout.resume(), 5);
      });
      child.on("close", (status) => (clearTimeout(timer), resolve({ status, output })));
    });
  }

  test("ends with its status although the App left a timer running, and loses no output", async () => {
    // Fails before any request: nothing reaches Discord.
    project({ "src/app.ts": `setInterval(() => {}, 1000)\nthrow new Error("x".repeat(300_000) + " THE END")` });
    const { status, output } = await execute({});
    expect(status).toBe(1);
    expect(output.replace(/\s+/g, " ")).toContain("THE END");
    expect(output.match(/x/g)!.length).toBeGreaterThanOrEqual(300_000);
  });

  test("an unset NODE_ENV is production's, as in vite build; development's with --mode development", async () => {
    project({ "src/app.ts": `throw new Error("DEV is " + import.meta.env.DEV)` });
    expect((await execute({})).output).toContain("DEV is false");
    expect((await execute({ NODE_ENV: "development" })).output).toContain("DEV is true");
  });
});
