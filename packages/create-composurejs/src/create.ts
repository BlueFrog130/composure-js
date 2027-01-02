// `pnpm create composurejs [dir]`: asks what it needs (commander flags skip the questions), writes
// the template, installs.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { cancel, confirm, intro, isCancel, log, note, outro, select, spinner, text } from "@clack/prompts";
import { Command, CommanderError, Option } from "commander";
import pkg from "../package.json" with { type: "json" };
import { type DevIds, generate, installLink, packageManagerOf, runScript, type Template, TEMPLATES, type Versions } from "./templates.ts";

export interface CreateOptions {
  template?: Template;
  /** The Dev Application's id. */
  application?: string;
  /** dev Sync's guild id. */
  guild?: string;
  install?: boolean;
  yes?: boolean;
}

/** How an install went; `output` is everything the package manager printed, or why it did not start. */
export interface InstallResult {
  ok: boolean;
  output: string;
}

/** What the CLI does with the world: replaced in tests. */
export interface Env {
  cwd: string;
  /** `npm_config_user_agent`: which package manager ran us. */
  userAgent: string | undefined;
  interactive: boolean;
  versions: Versions;
  install(dir: string, packageManager: string): Promise<InstallResult>;
  out(text: string): void;
  err(text: string): void;
}

/** A Discord id (snowflake). */
const ID = /^\d+$/;

const NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** Runs the CLI; resolves to the exit status. */
export async function main(argv: string[], env: Env): Promise<number> {
  let status = 0;
  const program = new Command("create-composurejs")
    .description("Create a composurejs Discord bot")
    .version(pkg.version, "-v, --version")
    .argument("[dir]", "directory to create the bot in")
    .addOption(new Option("-t, --template <template>", "the platform").choices(Object.keys(TEMPLATES)))
    .option("--application <id>", "your Dev Application's id, for the Dev Loop")
    .option("--guild <id>", "your dev guild's id, for dev Sync")
    .option("--no-install", "skip installing dependencies")
    .option("-y, --yes", "use the defaults for anything not given")
    .exitOverride()
    .configureOutput({ writeOut: (t) => env.out(t.trimEnd()), writeErr: (t) => env.err(t.trimEnd()) })
    .action(async (dir: string | undefined, options: CreateOptions) => {
      status = await create(dir, options, env);
    });
  try {
    await program.parseAsync(argv, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    throw error;
  }
  return status;
}

async function create(dirArg: string | undefined, options: CreateOptions, env: Env): Promise<number> {
  intro("create-composurejs");
  const ask = env.interactive && !options.yes;
  const stop = (message: string) => (cancel(message), 1);
  for (const key of ["application", "guild"] as const) {
    const id = options[key];
    if (id !== undefined && !ID.test(id)) return stop(`--${key} must be a Discord id (digits), not "${id}"`);
  }

  let dir = dirArg;
  if (!dir) {
    if (!ask) dir = "my-bot";
    else {
      const answer = await text({ message: "Where should the bot go?", placeholder: "my-bot", defaultValue: "my-bot" });
      if (isCancel(answer)) return stop("Cancelled.");
      dir = answer;
    }
  }
  const target = resolve(env.cwd, dir);
  const name = basename(target)
    .toLowerCase()
    .replace(/[^a-z0-9-._~]/g, "-");
  if (!NAME.test(name)) return stop(`"${name}" is not a valid package name`);
  if (existsSync(target) && readdirSync(target).length > 0) {
    if (!ask) return stop(`${dir} is not empty`);
    const go = await confirm({ message: `${dir} is not empty. Write into it anyway?`, initialValue: false });
    if (isCancel(go) || !go) return stop("Cancelled.");
  }

  let template = options.template;
  if (!template) {
    if (!ask) template = "cloudflare";
    else {
      const answer = await select({
        message: "Where will it run?",
        options: (Object.entries(TEMPLATES) as [Template, (typeof TEMPLATES)[Template]][]).map(([value, { label, hint }]) => ({ value, label, hint })),
      });
      if (isCancel(answer)) return stop("Cancelled.");
      template = answer;
    }
  }

  // The Dev Loop's ids (ADR 0031): both optional, written literally into vite.config.ts.
  const dev: DevIds = {};
  for (const [key, message] of [
    ["application", "Your Dev Application's id? (Developer Portal → General Information; Enter to skip)"],
    ["guild", "Your dev guild's id, for dev Sync? (Developer Mode → right-click your test server → Copy Server ID; Enter to skip)"],
  ] as const) {
    let id = options[key];
    if (id === undefined && ask) {
      const answer = await text({ message, placeholder: "skip", validate: (value) => (value?.trim() && !ID.test(value.trim()) ? "A Discord id is digits only" : undefined) });
      if (isCancel(answer)) return stop("Cancelled.");
      id = answer?.trim();
    }
    if (id) dev[key] = id;
  }

  const pm = packageManagerOf(env.userAgent);
  const files = generate(template, name, env.versions, dev, pm);
  for (const [path, content] of Object.entries(files)) {
    const file = join(target, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  log.success(`Created ${name} for ${TEMPLATES[template].label} in ${relative(env.cwd, target) || "."}`);

  let install = options.install !== false;
  if (install && ask) {
    const answer = await confirm({ message: `Install dependencies with ${pm}?`, initialValue: true });
    if (isCancel(answer)) return stop("Cancelled.");
    install = answer;
  }
  let installed = false;
  if (install) {
    const s = spinner();
    s.start(`Installing with ${pm}`);
    const result = await env.install(target, pm);
    installed = result.ok;
    if (installed) s.stop("Installed");
    else {
      s.error(`${pm} install failed:`);
      env.err(result.output.trimEnd());
    }
  }

  const cd = relative(env.cwd, target);
  note(
    [
      ...(cd ? [`cd ${cd}`] : []),
      ...(installed ? [] : [`${pm} install`]),
      "cp .env.example .env.local    # then fill in the Dev Application's",
      ...(dev.application && dev.guild ? [] : ["# and fill dev in vite.config.ts (see README.md)"]),
      `${runScript(pm, "dev")}    # tunnel, dev Sync, and the bot`,
    ].join("\n"),
    "Next steps",
  );
  // Outside the box, whose border would cut the link when it wraps.
  if (dev.application) log.info(`Add the Dev Application's bot to your test server:\n${installLink(dev.application)}`);
  outro("Happy hacking!");
  return 0;
}

/** Runs `<pm> install` in `dir`, keeping what it prints for the case that it fails. */
export function install(dir: string, packageManager: string): Promise<InstallResult> {
  return new Promise((done) => {
    let output = "";
    const child = spawn(packageManager, ["install"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (output += text));
    child.on("close", (code) => done({ ok: code === 0, output }));
    child.on("error", (error) => done({ ok: false, output: error.message }));
  });
}
