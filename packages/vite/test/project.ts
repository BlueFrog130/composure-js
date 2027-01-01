// A throwaway bot, built by a real `vite build` and run: handlers only exist once compiled.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as composurejs from "composurejs";
import type * as testing from "composurejs/testing";
import { build, createLogger, defaultServerConditions } from "vite";
import composure, { type ComposureOptions, LOCK_FILE, type LockedHandler } from "../src/index.ts";

/** What a built bot exports: its App and its own copy of the test kit, one core for both. */
export type BuiltBot = { app: composurejs.App } & Pick<typeof testing, "answer" | "chatInput" | "component">;

export interface BuildOptions extends ComposureOptions {
  ci?: boolean;
  /** Vite's. */
  define?: Record<string, string>;
}

export class Project {
  readonly dir = fileURLToPath(new URL(`./.tmp/${Math.random().toString(36).slice(2)}/`, import.meta.url));
  #builds = 0;

  constructor(files: Record<string, string>) {
    this.write({
      "package.json": JSON.stringify({ type: "module" }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", jsxImportSource: "composurejs" } }),
      "bot.ts": `export { app } from "./src/app.tsx"\nexport { answer, chatInput, component } from "composurejs/testing"`,
      ...files,
    });
  }

  write(files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(this.dir + file), { recursive: true });
      writeFileSync(this.dir + file, text);
    }
  }

  /** `vite build`; the warnings it printed, and with them where its output is. */
  async build({ ci, define = {}, ...options }: BuildOptions = {}): Promise<{ warnings: string[]; out: string }> {
    const warnings: string[] = [];
    const logger = createLogger("warn");
    logger.warn = (msg) => void warnings.push(msg);
    const before = process.env.CI;
    if (ci) process.env.CI = "true";
    else delete process.env.CI;
    const outDir = `out${++this.#builds}`;
    try {
      await build({
        root: this.dir,
        configFile: false,
        define,
        customLogger: logger,
        logLevel: "warn",
        plugins: [composure({ placement: false, ...options })],
        ssr: { noExternal: true, resolve: { conditions: ["@composurejs/source", ...defaultServerConditions] } },
        build: { ssr: "bot.ts", outDir, sourcemap: true, rolldownOptions: { output: { entryFileNames: "bot.js" } } },
      });
    } finally {
      if (before === undefined) delete process.env.CI;
      else process.env.CI = before;
    }
    return { warnings, out: `${this.dir}${outDir}/bot.js` };
  }

  /** Builds and loads the bot, as a deploy does: nothing is left of an earlier one. */
  async deploy(options?: BuildOptions): Promise<BuiltBot> {
    const { out } = await this.build(options);
    return (await import(/* @vite-ignore */ pathToFileURL(out).href)) as BuiltBot;
  }

  get lock(): Record<string, LockedHandler> {
    return JSON.parse(readFileSync(`${this.dir}${LOCK_FILE}`, "utf8")) as Record<string, LockedHandler>;
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
