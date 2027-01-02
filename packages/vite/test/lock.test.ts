// The Handler Lock (ADR 0029, 0035) over real `vite build`s of a throwaway project.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { createServer, createLogger } from "vite";
import composure, { LOCK_FILE } from "../src/index.ts";
import { diffLock, type HandlerLock } from "../src/lock.ts";
import { type ShippedHandler, transformHandlers } from "../src/transform.ts";
import { Project } from "./project.ts";

let project: Project;

const source = (extra = "", poll = "c.user.id") => `
import { App, Button, command, named, Row } from "composurejs"
export const Menu = ({ owner }: { owner: string }) => (
  <Row>
    <Button onClick={(c) => c.reply(owner)}>Who</Button>
    ${extra}
    <Button onClick={named("poll-yes", (c) => c.reply(${poll}))}>Yes</Button>
  </Row>
)
export const app = new App().command(command({ name: "menu", description: "M", handler: (c) => <Menu owner={c.user.id} /> }))
`;
const setup = (code: string) => (project = new Project({ "src/app.tsx": code }));
const edit = (code: string) => project.write({ "src/app.tsx": code });
const warningsOf = async (options?: Parameters<Project["build"]>[0]) => (await project.build(options)).warnings.join("\n");

afterEach(() => project?.remove());

describe("Handler Lock", () => {
  test("the first build writes every handler id with where it is, what it captures and what it does", async () => {
    setup(source());
    await project.build();
    const { "poll-yes": poll, ...generated } = project.lock;
    expect(poll).toEqual({ where: "src/app.tsx: Menu", captures: [] });
    expect(Object.values(generated)).toEqual([{ where: "src/app.tsx: Menu", captures: ["owner"], hash: expect.stringMatching(/^[\w-]{8}$/) }]);
  });

  test("a local build that drops an id warns and updates the lock; CI fails instead and writes nothing", async () => {
    setup(source(`<Button onClick={() => "extra"}>Extra</Button>`));
    await project.build();
    const before = project.lock;
    edit(source());

    await expect(project.build({ ci: true })).rejects.toThrow(/Buttons already sent would answer "This message is outdated."[\s\S]*no longer in the code/);
    expect(project.lock).toEqual(before);

    expect(await warningsOf()).toMatch(/would answer "This message is outdated."[\s\S]*src\/app\.tsx: Menu\): no longer in the code/);
    expect(Object.keys(project.lock)).toHaveLength(2);
    expect(await warningsOf({ ci: true })).toBe("");
  });

  test("a named() handler capturing something new breaks old buttons too", async () => {
    setup(source());
    await project.build();
    edit(source("", "owner"));
    await expect(project.build({ ci: true })).rejects.toThrow("poll-yes (src/app.tsx: Menu): captures [owner], was []");
  });

  test("new handlers pass in CI with a warning; handlerLock: false turns it off", async () => {
    setup(source());
    await project.build();
    edit(source(`<Button onClick={() => "extra"}>Extra</Button>`));
    expect(await warningsOf({ ci: true })).toMatch(`${LOCK_FILE} is missing 1 new handler: run vite build locally`);

    rmSync(`${project.dir}${LOCK_FILE}`);
    await project.build({ handlerLock: false });
    expect(existsSync(`${project.dir}${LOCK_FILE}`)).toBe(false);
  });

  test("the module's source or URL, imported next to it, does not replace its handlers", async () => {
    setup(`import text from "./app.tsx?raw"\nimport url from "./app.tsx?url"\n${source()}\nexport const imported = [text, url]`);
    await project.build();
    expect(Object.keys(project.lock)).toHaveLength(2);
  });

  test("one id in two files fails the build: the bot would not start", async () => {
    setup(`import { Other } from "./other.tsx"\nexport const used = Other\n${source()}`);
    project.write({ "src/other.tsx": `import { Button, named } from "composurejs"\nexport const Other = () => <Button onClick={named("poll-yes", () => "x")}>x</Button>` });
    await expect(project.build()).rejects.toThrow(/Handler id "poll-yes" is used twice: at src\/\S+:\d+:\d+ and at src\/\S+:\d+:\d+/);
  });
});

/** A panel whose buttons all capture the same, so their ids differ by position alone. */
const panel = (...buttons: string[]) => `
import { App, Button, command, named, Row } from "composurejs"
const Panel = ({ id }: { id: string }) => (
  <Row>
    ${buttons.join("\n    ")}
  </Row>
)
export const app = new App().command(command({ name: "panel", description: "P", handler: () => <Panel id="42" /> }))
`;
const button = (label: string, says = label) => `<Button onClick={(c) => c.reply("${says} " + id)}>${label}</Button>`;
const pinned = (id: string, label: string) => `<Button onClick={named("${id}", (c) => c.reply("${label} " + id))}>${label}</Button>`;
const [approve, reject, remove] = [button("approve"), button("reject"), button("remove")];

describe("an id that now runs another handler", () => {
  test.each([
    ["inserting above", [remove, approve, reject]],
    ["inserting between", [approve, remove, reject]],
    ["deleting the first", [reject]],
    ["deleting the last", [approve]],
    ["swapping two", [reject, approve]],
    ["inserting above and editing the one that moved", [remove, button("approve", "approved!"), button("reject", "rejected!")]],
  ])("%s fails in CI, warns locally", async (_, after) => {
    setup(panel(approve, reject));
    await project.build();
    const before = project.lock;
    edit(panel(...after));
    await expect(project.build({ ci: true })).rejects.toThrow(/named\("_[\w-]{7}", \.\.\)|no longer in the code/);
    expect(project.lock).toEqual(before);
    expect(await warningsOf()).toContain(`no longer match ${LOCK_FILE}, which is now updated`);
    expect(await warningsOf({ ci: true })).toBe("");
  });

  test.each([
    ["appending", [approve, reject, remove], "is missing 1 new handler"],
    ["editing a body", [button("approve", "approved!"), reject], "has 1 handler as before an edit"],
    ["editing one and appending after the last", [button("approve", "approved!"), reject, remove], "is missing 1 new handler, and has 1 handler as before an edit"],
  ])("%s passes in CI, which says the lock is stale; a local build updates it silently", async (_, after, says) => {
    setup(panel(approve, reject));
    await project.build();
    edit(panel(...after));
    expect(await warningsOf({ ci: true })).toContain(`${LOCK_FILE} ${says}: run vite build locally and commit it.`);
    expect(await warningsOf()).toBe("");
    expect(await warningsOf({ ci: true })).toBe("");
  });

  test("the failure prints the named() call that keeps the old buttons working, and it does", async () => {
    setup(panel(approve, reject));
    const first = await project.deploy();
    const sent = await first.answer(first.app, first.chatInput("panel"));
    const old = { approve: sent.click("approve").build(), reject: sent.click("reject").build() };
    const idOf = (click: { data: { custom_id: string } }) => click.data.custom_id.split("~")[0]!;
    const [approveId, rejectId] = [idOf(old.approve as never), idOf(old.reject as never)];

    edit(panel(remove, approve, reject));
    const failure = await project.build({ ci: true }).then(
      () => "",
      (error: Error) => error.message,
    );
    expect(failure).toContain("Buttons already sent would run another handler");
    expect(failure).toContain(
      `- ${approveId} (src/app.tsx: Panel): now runs the handler at src/app.tsx:5:22; the one it ran is at src/app.tsx:6:22: write it as named("${approveId}", ..)`,
    );
    expect(failure).toContain(
      `- ${rejectId} (src/app.tsx: Panel): now runs the handler at src/app.tsx:6:22; the one it ran is at src/app.tsx:7:22: write it as named("${rejectId}", ..)`,
    );

    edit(panel(remove, pinned(approveId, "approve"), pinned(rejectId, "reject")));
    const second = await project.deploy({ ci: true });
    expect((await second.answer(second.app, old.approve)).text).toBe("approve 42");
    expect((await second.answer(second.app, old.reject)).text).toBe("reject 42");
    // The handler in approve's old position got an id of its own.
    const now = await second.answer(second.app, second.chatInput("panel"));
    expect((await second.answer(second.app, now.click("remove"))).text).toBe("remove 42");
    expect((await second.answer(second.app, now.click("approve"))).text).toBe("approve 42");
    await project.build();
    expect(await warningsOf({ ci: true })).toBe("");
  });

  test("a handler that moved to another file can keep its id too", async () => {
    setup(panel(approve, reject));
    await project.build();
    edit(`import { Other } from "./other.tsx"\n${panel(approve)}\nexport const used = Other`);
    project.write({ "src/other.tsx": `import { Button } from "composurejs"\nexport const Other = ({ id }: { id: string }) => ${reject}` });
    await expect(project.build({ ci: true })).rejects.toThrow(
      /_[\w-]{7} \(src\/app\.tsx: Panel\): no longer in the code; its handler is now at src\/other\.tsx:2:\d+: write it as named\("_/,
    );
  });

  test("a lock without fingerprints is upgraded by a local build; CI says it cannot see moves", async () => {
    setup(panel(approve, reject));
    await project.build();
    const withHashes = project.lock;
    const old = Object.fromEntries(Object.entries(withHashes).map(([id, { where, captures }]) => [id, { where, captures }]));
    writeFileSync(`${project.dir}${LOCK_FILE}`, JSON.stringify(old));
    expect(await warningsOf({ ci: true })).toContain(`${LOCK_FILE} has no fingerprint for 2 handlers`);
    expect(project.lock).toEqual(old);
    expect(await warningsOf()).toBe("");
    expect(project.lock).toEqual(withHashes);
  });
});

describe("vite dev", () => {
  test("warns once about handlers that moved or went, not about edits", async () => {
    setup(panel(approve, reject));
    await project.build();
    const warnings: string[] = [];
    const logger = createLogger("warn");
    logger.warn = (msg) => void warnings.push(msg);
    const vitest = process.env.VITEST;
    delete process.env.VITEST;
    const server = await createServer({
      root: project.dir,
      configFile: false,
      customLogger: logger,
      plugins: [composure({ placement: false })],
      appType: "custom",
      server: { middlewareMode: true, ws: false, watch: null },
    });
    try {
      const load = async (code: string) => {
        edit(code);
        server.moduleGraph.invalidateAll();
        warnings.length = 0;
        await server.transformRequest("/src/app.tsx", { ssr: true });
        return warnings.join("\n");
      };
      expect(await load(panel(button("approve", "approved!"), reject))).toBe("");
      expect(await load(panel(remove, approve, reject))).toMatch(/src\/app\.tsx no longer matches composure\.handlers\.json\. Buttons already sent would run another handler/);
      expect(await load(`// shifted a line\n${panel(remove, approve, reject)}`)).toBe("");
      expect(await load(panel(approve))).toMatch("no longer in the code");
    } finally {
      await server.close();
      process.env.VITEST = vitest;
    }
  });
});

describe("diffLock", () => {
  const none = { removed: [], changed: [], moved: [], edited: [], unhashed: [], added: [] };
  /** One owner's handlers in order; `_0` is the id of position 0. */
  const handlers = (...hashes: string[]): ShippedHandler[] =>
    hashes.map((hash, ordinal) => ({ id: `_${ordinal}`, where: "f: A", captures: ["n"], hash, named: false, series: "A", ordinal, at: `f:${ordinal}:1` }));
  const lock = (...hashes: string[]): HandlerLock => Object.fromEntries(handlers(...hashes).map(({ id, where, captures, hash }) => [id, { where, captures, hash }]));

  test("compares by id and captures", () => {
    const [a, b] = handlers("a", "b") as [ShippedHandler, ShippedHandler];
    expect(diffLock(lock("a", "b"), [a, { ...b, id: "_z", where: "g: B" }])).toEqual({ ...none, removed: ["_1"], added: ["_z"] });
    expect(diffLock(lock("a", "b"), [{ ...a, captures: ["m"] }, b])).toEqual({ ...none, changed: ["_0"] });
  });

  test.each<[string, string[], string[], Partial<typeof none> | Record<string, string[]>]>([
    ["nothing", ["a", "b"], ["a", "b"], {}],
    ["insert above", ["a"], ["x", "a"], { moved: ["_0"], added: ["_1"] }],
    ["insert above, the others edited", ["a", "b"], ["x", "a2", "b2"], { moved: ["_0", "_1"], added: ["_2"] }],
    ["swap", ["a", "b"], ["b", "a"], { moved: ["_0", "_1"] }],
    ["swap, one edited", ["a", "b"], ["b", "a2"], { moved: ["_0", "_1"] }],
    ["append", ["a", "b"], ["a", "b", "x"], { added: ["_2"] }],
    ["edit both", ["a", "b"], ["a2", "b2"], { edited: ["_0", "_1"] }],
    ["edit the first, append", ["a", "b"], ["a2", "b", "x"], { edited: ["_0"], added: ["_2"] }],
    ["edit the last, append: as much an insert", ["a", "b"], ["a", "b2", "x"], { moved: ["_1"], added: ["_2"] }],
    ["delete the first of two with one body", ["a", "a", "b"], ["a", "b"], { moved: ["_1"], removed: ["_2"] }],
    ["edit one of two with one body", ["a", "a"], ["a2", "a"], { edited: ["_0"] }],
    ["insert above with an edit: a repeated body is no landmark", ["a", "x", "x"], ["new", "a2", "x", "x"], { moved: ["_0", "_1"], added: ["_3"] }],
    ["delete above, append", ["a", "b"], ["b", "x"], { moved: ["_0", "_1"] }],
  ])("%s", (_, before, after, expected) => {
    expect(diffLock(lock(...before), handlers(...after))).toEqual({ ...none, ...expected });
  });

  test("a handler given the id it had, and the one in its place", () => {
    const [x, a] = handlers("x", "a") as [ShippedHandler, ShippedHandler];
    expect(
      diffLock(lock("a"), [
        { ...x, id: "_new" },
        { ...a, id: "_0", named: true },
      ]),
    ).toEqual({ ...none, added: ["_new"] });
  });
});

describe("fingerprints", () => {
  const hash = (handler: string) =>
    transformHandlers(`import { Button } from "composurejs"\nexport const V = ({ n }) => <Button onClick={${handler}} />`, "/b/a.tsx", { isGlobal: () => true })!.handlers[0]!.hash;

  test.each([
    ["whitespace, semicolons, parentheses", `(c) => { const x = "a"; return c.reply(x + (n * 2)); }`, `(c)=>{\n const x="a"\n return (c.reply(x + n * 2))\n}`],
    ["quotes, trailing commas, number and key style", `(c) => f("a", { "b": 1.0, c: [1,2] })`, `c => f('a', {\n  b: 1,\n  c: [1, 2,],\n},)`],
    ["types and comments", `(c: Context<Env>): string => (n as number)! /* n */`, `(c) => n`],
    [
      "JSX layout",
      `() => <Row><Text a="x">Hi {n} there</Text><Button>ok</Button></Row>`,
      `() => (\n  <Row>\n    {/* text */}\n    <Text a={"x"}>\n      Hi {n}{" "}\n      there\n    </Text>\n    <Button>ok</Button>\n  </Row>\n)`,
    ],
  ])("do not change with %s", (_, a, b) => expect(hash(a)).toBe(hash(b)));

  test.each([
    ["a string", `() => "a"`, `() => "b"`],
    ["a type of literal", `() => "1"`, `() => 1`],
    ["an operator", `() => n + 1`, `() => n - 1`],
    ["?.", `() => n?.a`, `() => n.a`],
    ["await", `async (c) => { await f(c) }`, `async (c) => { f(c) }`],
    ["JSX text", `() => <Text>a b</Text>`, `() => <Text>a c</Text>`],
    ["a regex", `() => /a/`, `() => /a/i`],
  ])("change with %s", (_, a, b) => expect(hash(a)).not.toBe(hash(b)));
});
