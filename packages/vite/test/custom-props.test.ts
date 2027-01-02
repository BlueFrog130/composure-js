// A component's own on* props (ADR 0036): handlers and callbacks given to components of other files,
// built, rendered and clicked.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type BuiltBot, Project } from "./project.ts";

const files = {
  "src/confirm.tsx": `
import { Button, type ClickHandler, Row } from "composurejs"
export const Confirm = ({ onConfirm, onCancel, yes = "Yes" }: { onConfirm: ClickHandler; onCancel?: ClickHandler; yes?: string }) => (
  <Row>
    <Button style="danger" onClick={onConfirm}>{yes}</Button>
    {onCancel && <Button onClick={onCancel}>No</Button>}
  </Row>
)
// Calls its prop from a handler of its own, which cannot work.
export const Calling = ({ onConfirm }: { onConfirm: (c: unknown) => string }) => <Row><Button onClick={(c) => onConfirm(c)}>Call</Button></Row>`,
  // A second wrapper, passing the props of the first on by name and by spread.
  "src/delete.tsx": `
import type { ClickHandler } from "composurejs"
import { Confirm } from "./confirm.tsx"
export const Delete = ({ onDelete, ...rest }: { onDelete: ClickHandler; onCancel?: ClickHandler }) => <Confirm yes="Delete" onConfirm={onDelete} {...rest} />`,
  "src/pager.tsx": `
import { Button, type ClickHandler, Row, Text } from "composurejs"
export const Pager = (props: { items: { id: string }[]; page: number; onPrevious: ClickHandler; onNext: ClickHandler; onItem(item: { id: string }, i: number): JSX.Element }) => {
  const { onPrevious, onNext } = props
  return (
    <>
      <Text>{props.items.map((item) => item.id).join(",")} on {props.page}</Text>
      {props.items.map((item, i) => props.onItem(item, i))}
      <Row>
        <Button onClick={onPrevious}>previous</Button>
        <Button onClick={onNext}>next</Button>
      </Row>
    </>
  )
}`,
  "src/app.tsx": `
import { App, Button, type ClickHandler, command, type ComponentContext, Label, Modal, Row, Text, TextInput } from "composurejs"
import { recordLogs } from "composurejs/testing"
import { Calling, Confirm } from "./confirm.tsx"
import { Delete } from "./delete.tsx"
import { Pager } from "./pager.tsx"

const List = ({ page }: { page: number }) => {
  const db = new Map([["a", 1], ["b", 2]])
  const label = (id: string) => "open " + id
  return (
    <Pager
      page={page}
      items={[...db.keys()].map((id) => ({ id }))}
      onPrevious={() => <List page={page - 1} />}
      onNext={() => <List page={page + 1} />}
      // Only called while it renders: a Map and a local function are fine.
      onItem={(item, i) => <Row><Button onClick={(c) => c.reply(item.id + i + page)}>{label(item.id) + db.get(item.id)}</Button></Row>}
    />
  )
}
const Ask = ({ item, sure }: { item: string; sure: boolean }) => {
  const keep = (c: ComponentContext) => c.reply("kept " + item)
  return (
    <Delete onDelete={sure ? (c) => c.reply("deleted " + item) : () => <Ask item={item} sure />} onCancel={keep} />
  )
}
function shared(c: ComponentContext) { return c.reply("shared by " + c.user.username) }
const Twice = () => <><Confirm yes="one" onConfirm={shared} /><Confirm yes="two" onConfirm={shared} onCancel={later} /></>
function later(c: ComponentContext) { return c.reply("later") }

const Ask2 = ({ onSave }: { onSave: (c: unknown, v: { why: string }) => unknown }) => <Modal title="Why?" onSubmit={onSave as never}><Label text="Why?"><TextInput name="why" /></Label></Modal>
const Why = ({ id }: { id: string }) => <Ask2 onSave={(c: any, v) => c.reply(id + ": " + v.why)} />

const Blocked = () => { const save = () => "saved"; return <Confirm onConfirm={() => save()} /> }
const Unserialisable = ({ user }: { user: object }) => <Confirm onConfirm={() => JSON.stringify(user)} />

const views: Record<string, () => JSX.Element> = {
  list: () => <List page={1} />,
  ask: () => <Ask item="cookie" sure={false} />,
  twice: () => <Twice />,
  why: () => <Why id="42" />,
  blocked: () => <Blocked />,
  unserialisable: () => <Unserialisable user={{ a: 1 }} />,
  calling: () => <Calling onConfirm={() => "x"} />,
}
export const { logger, entries: logs } = recordLogs()
export const app = new App({ logger })
for (const [name, view] of Object.entries(views)) app.command(command({ name, description: "x", handler: view }))`,
  "bot.ts": `export { app, logs } from "./src/app.tsx"\nexport { answer, chatInput, component } from "composurejs/testing"`,
};

let project: Project;
let bot: BuiltBot & { logs: { error?: Error }[] };
beforeAll(async () => {
  project = new Project(files);
  bot = (await project.deploy()) as typeof bot;
});
afterAll(() => project?.remove());

const show = (name: string) => bot.answer(bot.app, bot.chatInput(name));
const click = async (on: Awaited<ReturnType<typeof show>>, label: string) => bot.answer(bot.app, on.click(label));

describe("a component's own on* props", () => {
  test("are handlers when the component places them, and functions when it calls them", async () => {
    const list = await show("list");
    expect(list.text).toBe("a,b on 1");
    const next = await click(await click(list, "next"), "next");
    expect([next.type, next.text]).toEqual([7, "a,b on 3"]);
    expect((await click(next, "previous")).text).toBe("a,b on 2");
    expect((await click(next, "open b2")).text).toBe("b13");
  });

  test("pass through two components of other files, by name and by spread; a local function too", async () => {
    const ask = await show("ask");
    expect((await click(ask, "No")).text).toBe("kept cookie");
    const sure = await click(ask, "Delete");
    expect(sure.type).toBe(7);
    expect((await click(sure, "Delete")).text).toBe("deleted cookie");
  });

  test("take a module-level function, on two components of one message", async () => {
    const twice = await show("twice");
    expect((await click(twice, "one")).text).toBe("shared by alice");
    expect((await click(twice, "two")).text).toBe("shared by alice");
    expect((await click(twice, "No")).text).toBe("later");
  });

  test("answer a modal", async () => {
    const opened = await show("why");
    expect((await bot.answer(bot.app, opened.submit({ why: "because" }))).text).toBe("42: because");
  });

  test.each([
    ["blocked", /^src\/app\.tsx:\d+:\d+: The onConfirm handler reads save, a function declared inside a function/],
    ["unserialisable", /captures `user`, which is an object/],
    ["calling", /captures `onConfirm`, which is a function; pass it on as the prop itself \(onClick=\{onConfirm\}\)/],
  ])("that cannot be handlers fail only where they are placed as one: %s", async (name, message) => {
    expect((await show(name)).isEphemeral).toBe(true);
    expect(bot.logs.pop()?.error?.message).toMatch(message);
  });
});
