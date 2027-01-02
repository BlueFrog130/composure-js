// docs/guide/reference.md lists every option, flag and environment variable. This reads them from the
// source and fails when one is missing from the page, or is on it but gone.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const page = read("docs/guide/reference.md");

/** The page under a heading, up to the next heading. */
function section(heading: string): string {
  const [, rest] = page.split(`\n${heading}\n`);
  if (rest === undefined) throw new Error(`reference.md has no heading "${heading}"`);
  return rest.split(/\n#+ /)[0]!;
}

/** The names a section's tables start their rows with: `` | `name` `` or `` | `name <arg>` ``. */
const documented = (heading: string) => [...section(heading).matchAll(/^\| `([^`]+)`/gm)].map((m) => m[1]!).sort();

/** The members of an exported interface, one per line at its first level. */
function members(path: string, name: string): string[] {
  const body = read(path).match(new RegExp(`^export interface ${name}\\b.*\\{\\n([\\s\\S]*?)^\\}`, "m"))?.[1];
  if (body === undefined) throw new Error(`${path} has no interface ${name}`);
  return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!).sort();
}

test.each([
  ["## App options", "packages/composurejs/src/app.ts", "AppOptions"],
  ["### Logger options", "packages/composurejs/src/log.ts", "LoggerOptions"],
  ["### `composure()`", "packages/vite/src/index.ts", "ComposureOptions"],
  ["### `dev`", "packages/vite/src/dev.ts", "DevOptions"],
  ["### `server()`", "packages/vite/src/server-plugin.ts", "ServerOptions"],
  ["### `serve()`", "packages/vite/src/server.ts", "ServeOptions"],
])("%s lists every option", (heading, path, name) => {
  expect(documented(heading)).toEqual(members(path, name));
});

test("the CLI's commands and flags are listed", () => {
  const source = read("packages/cli/src/cli.ts");
  const commands = [...source.matchAll(/\.command\("(\w+)"\)/g)].map((m) => `composure ${m[1]}`);
  const flags = [...source.matchAll(/"(?:-\w, )?(--[a-z-]+)/g)].map((m) => m[1]!);
  const names = documented("## CLI").map((name) => name.replace(/ <.*/, ""));
  expect(names).toEqual([...new Set([...commands, ...flags])].sort());
});

test("every environment variable is listed", () => {
  const names = new Set<string>();
  for (const file of globSync("packages/{composurejs,vite,cli}/src/**/*.ts", { cwd: root })) {
    if (file.endsWith("schema.d.ts")) continue;
    const code = read(file).replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    for (const [, name] of code.matchAll(/(?<!meta\.)\benv\.([A-Z][A-Z_]+)\b/g)) names.add(name!);
    for (const [, name] of code.matchAll(/_VAR = "([A-Z_]+)"/g)) names.add(name!);
    for (const [, prefix] of code.matchAll(/_VAR_PREFIX = "([A-Z_]+)"/g)) names.add(`${prefix}<NAME>`);
  }
  names.delete("PATH"); // where commands are found, on any system
  expect(documented("## Environment variables")).toEqual([...names].sort());
});
