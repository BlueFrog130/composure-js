// The pages that say where things are must match the files. Checks that every file named in
// CLAUDE.md and docs/ARCHITECTURE.md exists, that ARCHITECTURE.md's file lists name every source
// file, that docs/adr/README.md lists every ADR, and that links between these pages and in the ADRs
// lead somewhere.  node scripts/check-docs.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const ARCHITECTURE = "docs/ARCHITECTURE.md";
const ADRS = "docs/adr";
const ADR_INDEX = `${ADRS}/README.md`;

// New files count before they are committed, deleted ones do not.
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((path) => path && existsSync(join(root, path)));
const topLevel = new Set(files.filter((path) => path.includes("/")).map((path) => path.split("/")[0]));
const problems = [];

/** Whether `name` is a file, or a folder, here; a relative one may be anywhere, and `*` and `NNNN` match any name. */
function exists(name) {
  const pattern = name
    .replace(/\/$/, "")
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", "[^/]*")
    .replaceAll("NNNN", "\\d{4}");
  const found = new RegExp(`(?:^|/)${pattern}(?:/|$)`);
  return files.some((path) => found.test(path));
}

/** Code that names a file: it has a source file's extension, or starts with one of this repository's folders. */
const looksLikePath = (code) => /^[\w@.*/-]+$/.test(code) && (/\w\.(?:[cm]?[jt]sx?|json|md|ya?ml|html)$/.test(code) || topLevel.has(code.split("/")[0]));

/** The Markdown outside code blocks. */
const prose = (path) => read(path).replace(/^```.*?^```/gms, "");

for (const page of ["CLAUDE.md", ARCHITECTURE]) {
  for (const [, code] of prose(page).matchAll(/`([^`\n]+)`/g)) {
    if (looksLikePath(code) && !exists(code)) problems.push(`${page} names ${code}, which does not exist`);
  }
}

// A heading that is a folder starts a list of its files: all of them, and no others.
const listed = new Map();
for (const section of read(ARCHITECTURE).split(/^##+ /m).slice(1)) {
  const folder = /^`([^`]+)`/.exec(section)?.[1];
  if (folder) listed.set(folder, new Set([...section.matchAll(/^- `([^`]+)`/gm)].map(([, name]) => name)));
}
const folderOf = (path) => path.slice(0, path.lastIndexOf("/"));
const sources = files.filter((path) => /^(?:packages\/[^/]+\/src|scripts)\//.test(path));
for (const path of sources) {
  const folder = folderOf(path);
  if (!listed.get(folder)?.has(path.slice(folder.length + 1))) problems.push(`${ARCHITECTURE} does not list ${path}: add a line under "### \`${folder}\`"`);
}
for (const [folder, names] of listed) {
  for (const name of names) if (!files.includes(`${folder}/${name}`)) problems.push(`${ARCHITECTURE} lists ${folder}/${name}, which does not exist`);
}

const adrs = readdirSync(join(root, ADRS)).filter((name) => name.endsWith(".md") && name !== "README.md");
for (const name of adrs) {
  if (!read(ADR_INDEX).includes(`(./${name})`)) problems.push(`${ADR_INDEX} does not list ${name}`);
}

for (const page of ["CLAUDE.md", "CONTRIBUTING.md", ARCHITECTURE, ADR_INDEX, ...adrs.map((name) => `${ADRS}/${name}`)]) {
  for (const [, target] of prose(page).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
    if (!/^[a-z]+:/.test(target) && !existsSync(join(root, dirname(page), target))) problems.push(`${page} links to ${target}, which does not exist`);
  }
}

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
