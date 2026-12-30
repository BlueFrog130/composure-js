// The published packages release together at one version (ADR 0021). Checks that the Changesets
// `fixed` group names every one of them, and that their versions agree. While changesets are pending
// the versions may differ: `changeset version` brings them together.  node scripts/check-versions.mjs
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (...path) => JSON.parse(readFileSync(join(root, ...path), "utf8"));

const published = readdirSync(join(root, "packages"))
  .filter((dir) => existsSync(join(root, "packages", dir, "package.json")))
  .map((dir) => readJson("packages", dir, "package.json"))
  .filter((pkg) => !pkg.private);
const { fixed } = readJson(".changeset", "config.json");
const pending = readdirSync(join(root, ".changeset")).filter((file) => file.endsWith(".md") && file !== "README.md");

const problems = [];
const names = published.map((pkg) => pkg.name).sort();
if (fixed.length !== 1 || [...fixed[0]].sort().join() !== names.join()) {
  problems.push(`"fixed" in .changeset/config.json must be one group of every published package: ${names.join(", ")}`);
}
const versions = published.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ");
const agree = new Set(published.map((pkg) => pkg.version)).size === 1;
if (!agree && pending.length === 0) {
  problems.push(`versions differ with no changeset pending to bring them together: ${versions}`);
}

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
console.log(agree ? `All at one version: ${versions}` : `Versions differ until the pending changesets are applied: ${versions}`);
