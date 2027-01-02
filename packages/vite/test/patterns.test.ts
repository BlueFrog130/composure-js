// Ordinary code in and around a handler, through a real `vite build`, a render and a click. One
// Command per case, so one build serves them all.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type BuiltBot, Project } from "./project.ts";

/** A component `V`, its props, and what clicking "go" answers. `more` is module-level code. */
interface Case {
  view: string;
  props?: string;
  says: string;
  more?: string;
}
const go = (handler: string) => `<Row><Button onClick={${handler}}>go</Button></Row>`;

const cases: Record<string, Case> = {
  "user?.name, with no user": { view: `({ user }: Props) => ${go(`(c) => c.reply(user?.name ?? "anon")`)}`, says: "anon" },
  "user?.name, with a user": { view: `({ user }: Props) => ${go(`(c) => c.reply(user?.name ?? "anon")`)}`, props: `user={{ name: "Ada" }}`, says: "Ada" },
  "a call on what ?. read, with no user": { view: `({ user }: Props) => ${go(`(c) => c.reply(user?.name.toUpperCase() ?? "anon")`)}`, says: "anon" },
  "a call on what ?. read": { view: `({ user }: Props) => ${go(`(c) => c.reply(user?.name.toUpperCase() ?? "anon")`)}`, props: `user={{ name: "Ada" }}`, says: "ADA" },
  "?. deeper down": { view: `({ user }: Props) => ${go(`(c) => c.reply(user?.team?.lead.name ?? "none")`)}`, props: `user={{ name: "Ada" }}`, says: "none" },
  "user!.name behind a guard, with no user": { view: `({ user, n }: Props) => ${go(`(c) => c.reply(n ? user!.name : "guarded")`)}`, says: "guarded" },
  "user!.name": { view: `({ user }: Props) => ${go(`(c) => c.reply(user!.name)`)}`, props: `user={{ name: "Ada" }}`, says: "Ada" },
  "(user as T).name": { view: `({ user }: Props) => ${go(`(c) => c.reply((user as { name: string }).name)`)}`, props: `user={{ name: "Ada" }}`, says: "Ada" },
  "text += item.name": {
    view: `({ user }: Props) => ${go(`(c) => { let text = "hi "; text += user.name; return c.reply(text) }`)}`,
    props: `user={{ name: "Ada" }}`,
    says: "hi Ada",
  },
  "n += text.length": { view: `({ text }: Props) => ${go(`(c) => { let n = 1; n += text.length; return c.reply(String(n)) }`)}`, props: `text="abc"`, says: "4" },
  "a variable of an unbraced case": {
    view: `({ n }: Props) => { switch (n) { case 1: const twice = n * 2; return ${go(`(c) => c.reply("twice " + twice)`)}; default: return null } }`,
    props: `n={1}`,
    says: "twice 2",
  },
  "a local handler in a case": {
    view: `({ n }: Props) => { switch (n) { case 1: const ok = (c: ComponentContext) => c.reply("n" + n); return ${go("ok")}; default: return null } }`,
    props: `n={1}`,
    says: "n1",
  },
  "a function declared in a case, named before it": {
    view: `({ n }: Props) => { switch (n) { case 1: return ${go("ok")}; case 2: function ok(c: ComponentContext) { return c.reply("n" + n) } default: return null } }`,
    props: `n={1}`,
    says: "n1",
  },
  "a case inside the handler, shadowing a prop": {
    view: `({ user }: Props) => ${go(`(c) => { switch (1) { default: const user = "inner"; return c.reply(user) } }`)}`,
    props: `user={{ name: "Ada" }}`,
    says: "inner",
  },
  "var from a nested block": { view: `({ n }: Props) => { if (n) { var label = "n" + n } return ${go(`(c) => c.reply(label)`)} }`, props: `n={2}`, says: "n2" },
  "var hoisted inside the handler, shadowing a prop": {
    view: `({ user }: Props) => ${go(`(c) => { if (c) { var user = "own" } return c.reply(user) }`)}`,
    props: `user={{ name: "Ada" }}`,
    says: "own",
  },
  "a local enum": { view: `() => { enum Size { S = 1, L = 9 } return ${go(`(c) => c.reply("size " + Size.L)`)} }`, says: "size 9" },
  "an enum inside the handler": { view: `({ n }: Props) => ${go(`(c) => { enum E { A = n } return c.reply("e" + E.A) }`)}`, props: `n={3}`, says: "e3" },
  "a class field": {
    view: `({ n }: Props) => ${go(`(c) => { class Box { value = n; twice = this.value * 2 } return c.reply(String(new Box().twice)) }`)}`,
    props: `n={4}`,
    says: "8",
  },
  "import.meta, next to a prop named meta": { view: `({ meta }: Props) => ${go(`(c) => c.reply(import.meta.env.MODE)`)}`, props: `meta={{ a: 1 }}`, says: "production" },
  "this and arguments of a function in the handler": {
    view: `() => ${go(`(c) => { const o = { a: 1, get() { return this.a + arguments.length } }; return c.reply(String(o.get())) }`)}`,
    says: "1",
  },
  "typeof of a global that may not be there": { view: `() => ${go(`(c) => c.reply(typeof notDefinedAnywhere)`)}`, says: "undefined" },
  "const { onClick } = props": {
    view: `() => <Destructured onClick={(c) => c.reply("passed")} />`,
    more: `const Destructured = (props: { onClick: ClickHandler }) => { const { onClick } = props; return ${go("onClick")} }`,
    says: "passed",
  },
  "const press = props.actions.press": {
    view: `({ n }: Props) => <Aliased actions={{ press: n as never }} onClick={(c) => c.reply("aliased")} />`,
    more: `const Aliased = (props: { actions: { press: ClickHandler }; onClick: ClickHandler }) => { const { actions, ...rest } = props; const press = rest.onClick; return ${go("press")} }`,
    says: "aliased",
  },
  "named imported under another name": { view: `({ n }: Props) => ${go(`pin("renamed", (c) => c.reply("n" + n))`)}`, props: `n={5}`, says: "n5" },
  "named<T>(..)": { view: `({ n }: Props) => ${go(`pin<ClickHandler>("typed", (c) => c.reply("n" + n))`)}`, props: `n={6}`, says: "n6" },
};

const names = Object.keys(cases);
let project: Project;
let bot: BuiltBot;

beforeAll(async () => {
  project = new Project({
    "src/app.tsx": `
import { App, Button, type ClickHandler, command, type ComponentContext, named as pin, Row } from "composurejs"
type Props = any
${names.map((name) => cases[name]!.more ?? "").join("\n")}
${names.map((name, i) => `const V${i} = ${cases[name]!.view}`).join("\n")}
export const app = new App()
${names.map((name, i) => `  .command(command({ name: "c${i}", description: "x", handler: () => <V${i} ${cases[name]!.props ?? ""} /> }))`).join("\n")}
`,
  });
  bot = await project.deploy();
});
afterAll(() => project?.remove());

test("a compile error says where; a name from define is none", async () => {
  const broken = new Project({
    "src/app.tsx": `import { App, Button } from "composurejs"\nexport const V = () => (\n  <Button onClick={(c) => c.reply(BUILD_ID + missing)}>x</Button>\n)\nexport const app = new App()`,
  });
  // Under Vitest the plugin takes any name, as a test may have globals of its own.
  const vitest = process.env.VITEST;
  delete process.env.VITEST;
  try {
    await expect(broken.build({ define: { BUILD_ID: `"1"` } })).rejects.toThrow(
      "src/app.tsx:3:46: The onClick handler reads missing, which the module neither declares nor imports",
    );
  } finally {
    process.env.VITEST = vitest;
    broken.remove();
  }
});

describe("built, rendered, clicked", () => {
  test.each(names)("%s", async (name) => {
    const shown = await bot.answer(bot.app, bot.chatInput(`c${names.indexOf(name)}`));
    expect([shown.type, shown.isEphemeral]).toEqual([4, false]);
    expect((await bot.answer(bot.app, shown.click("go"))).text).toBe(cases[name]!.says);
  });
});
