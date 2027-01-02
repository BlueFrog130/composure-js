// What a new user gets must work: packs the published packages, serves the tarballs from a local
// registry, creates a bot from every create-composurejs template with the packed starter, and runs
// its install, typecheck, tests and build. Nothing in the bot is edited, and nothing of this
// workspace is linked in, so a file missing from a tarball or an install the starter does not
// prepare for fails here and not after a release. Run after `pnpm build`:
//   node scripts/check-templates.mjs [--pm npm|pnpm[@version]|bun] [template..]
// pnpm without a version is this repository's (packageManager in package.json).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const NPM = "https://registry.npmjs.org";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const { values, positionals } = parseArgs({ options: { pm: { type: "string", default: "pnpm" } }, allowPositionals: true });
const pm = values.pm === "pnpm" ? readJson(join(root, "package.json")).packageManager : values.pm;
const [pmName, pmVersion] = pm.split("@");
if (!["npm", "pnpm", "bun"].includes(pmName)) throw new Error(`--pm must be npm, pnpm or bun, not "${values.pm}"`);
// A given version comes from npm through npx, whatever is installed here.
const pmCommand = pmVersion ? ["npx", "--yes", pm] : [pmName];

// Outside this repository: pnpm would apply the pnpm-workspace.yaml above a bot to it.
const out = mkdtempSync(join(tmpdir(), "composurejs-templates-"));
const tarballs = join(out, "tarballs");
const starter = join(out, "starter");
for (const dir of [tarballs, starter]) mkdirSync(dir, { recursive: true });

/** Runs a command; resolves to what it printed, rejects with it when the command fails. */
function run(command, cwd, env = process.env) {
  return new Promise((done, fail) => {
    const child = spawn(command[0], command.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(output) : fail(new Error(`$ ${command.join(" ")}  (exit ${code})\n${output.trimEnd()}`))));
  });
}

/** A registry of the packed packages. Every other request is redirected to npm. */
async function serveTarballs() {
  await run(["pnpm", "-r", "--filter", "./packages/*", "pack", "--pack-destination", tarballs], root);
  const packages = new Map();
  for (const file of readdirSync(tarballs)) {
    const manifest = JSON.parse(await run(["tar", "-xOf", file, "package/package.json"], tarballs));
    packages.set(manifest.name, {
      file,
      manifest,
      integrity: `sha512-${createHash("sha512")
        .update(readFileSync(join(tarballs, file)))
        .digest("base64")}`,
    });
  }
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname).slice(1);
    const packed = packages.get(path);
    if (packed) {
      const { file, manifest, integrity } = packed;
      const version = { ...manifest, dist: { tarball: `http://${request.headers.host}/-/packed/${file}`, integrity } };
      // pnpm holds back versions younger than a day, which would pick the published ones instead.
      const time = { [manifest.version]: "2020-01-01T00:00:00.000Z" };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ name: manifest.name, "dist-tags": { latest: manifest.version }, versions: { [manifest.version]: version }, time }));
    } else if (path.startsWith("-/packed/")) {
      response.end(readFileSync(join(tarballs, path.slice("-/packed/".length))));
    } else {
      response.writeHead(302, { location: NPM + request.url }).end();
    }
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  return { server, packages, url: `http://127.0.0.1:${server.address().port}/` };
}

const { server, packages, url } = await serveTarballs();
// npm and bun read npm_config_registry, pnpm 11 and later only pnpm_config_registry.
const env = { ...process.env, CI: "1", npm_config_registry: url, pnpm_config_registry: url };

/** Creates a bot from `template` and runs its scripts; resolves to what failed, if anything. */
async function check(template) {
  const dir = join(out, template);
  const started = Date.now();
  try {
    await run(["node", join(starter, "node_modules", "create-composurejs", "dist", "bin.js"), template, "--template", template, "--yes", "--no-install"], out, env);
    await run([...pmCommand, "install"], dir, env);
    for (const name of ["composurejs", "@composurejs/vite", "@composurejs/cli"]) {
      const { version } = readJson(join(dir, "node_modules", name, "package.json"));
      if (version !== packages.get(name).manifest.version) throw new Error(`installed ${name}@${version}, not the packed one`);
    }
    for (const script of ["typecheck", "test", "build"]) await run([...pmCommand, "run", script], dir, env);
    console.log(`ok ${template} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (error) {
    console.error(`\n!! ${template}: ${error.message}\n`);
    return template;
  }
}

try {
  console.log(`${pm}, Node ${process.version}: packed ${[...packages.keys()].join(", ")}`);
  // The starter and the lint plugin, which no template depends on, each installed from its tarball.
  await run(["npm", "install", "--no-save", "--no-audit", "--no-fund", "--prefix", starter, "create-composurejs", "@composurejs/eslint-plugin"], starter, env);
  await import(pathToFileURL(join(starter, "node_modules", "@composurejs", "eslint-plugin", "dist", "index.js")).href);
  const { TEMPLATES } = await import(pathToFileURL(join(starter, "node_modules", "create-composurejs", "dist", "index.js")).href);
  const unknown = positionals.filter((name) => !(name in TEMPLATES));
  if (unknown.length > 0) throw new Error(`no such template: ${unknown.join(", ")}`);
  const templates = positionals.length > 0 ? positionals : Object.keys(TEMPLATES);
  const failed = (await Promise.all(templates.map(check))).filter(Boolean);
  if (failed.length > 0) {
    process.exitCode = 1;
    console.error(`${failed.length} of ${templates.length} templates failed (${failed.join(", ")}); left in ${out}`);
  } else {
    rmSync(out, { recursive: true, force: true });
    console.log(`Each one installs, typechecks, tests and builds: ${templates.join(", ")}`);
  }
} finally {
  server.close();
}
