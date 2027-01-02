---
title: "Testing a Discord bot"
description: "Test Discord commands, button clicks and modals without reaching Discord: send signed Interactions to your App and check its answers."
---

# Testing

`composurejs/testing` sends your App signed Interactions and gives you its answers. They go through the same code as in production, signature check included. Requests your bot makes to Discord are recorded instead of sent.

```tsx twoslash
// @filename: app.tsx
import { App, Button, command, option, Row, Text } from "composurejs"
export const app = new App()
  .command(command({ name: "greet", description: "Greet", options: { user: option.user("Who") }, handler: (c, { user }) => `hi ${user.displayName}` }))
  .command(command({ name: "counter", description: "Counter", handler: () => <Row><Button onClick={() => <Text>done</Text>}>Go</Button></Row> }))
// @filename: app.test.ts
// ---cut---
import { expect, test } from "vitest"
import { answer, chatInput } from "composurejs/testing"
import { app } from "./app.tsx"

test("the App is valid", () => {
  app.check() // duplicate Commands, Discord's rules, ...
})

test("/greet greets", async () => {
  const res = await answer(app, chatInput("greet").user("user", { id: "2", username: "bob", global_name: "Bob" }))
  expect(res.text).toBe("hi Bob")
})

test("buttons update the message", async () => {
  const first = await answer(app, chatInput("counter"))
  const next = await answer(app, first.click("Go"))
  expect(next.type).toBe(7) // updated in place
})
```

## Builders

- `chatInput("name")`, with `.option(name, value)`, `.user(..)`, `.role(..)`, `.channel(..)`, `.attachment(..)` and `.subcommand("group", "sub")`.
- `autocomplete("name").focused("option", "partial input")`.
- `entryPoint("Launch")`; an answer that launches the Activity has `res.type` 12.
- `userCommand("name").target(user)` and `messageCommand("name").target(message)`.
- `component(customId).values([..])` and `modalSubmit(customId).field(name, value)`.
- On any builder: `.by(user)`, `.inGuild(id, member?)`, `.inDm()` and `.locale("fr")`; `.permissions(Permission.BanMembers)` for what `c.can` sees, and `.appPermissions(..)` for `c.appCan`.

## Responses

A response gives you:

- what came back: `res.text`, `res.type`, `res.isEphemeral`, `res.components`, `res.allComponents`, `res.component(customId)` and `res.files`
- the next Interaction, from what it shows: `res.click("+1")`, `res.select(id, ["a"])` (for a user, role or channel select, ids or `{ id: "2", username: "bob" }`) and `res.submit({ reason: "spam" })`

`submit()` sends every input of the modal, as Discord does: one you leave out has what the modal prefills, or is empty. A Form checks what it gets, so leaving out a required Field answers with the error a user would see. For users and roles with names, add `.users("who", [{ id: "2", username: "bob" }])` or `.roles(..)`.

Background Work (deferred edits, follow-ups) is held until `await res.settle()`, which runs it and returns every REST request made:

```tsx twoslash
// @filename: app.tsx
import { App, command } from "composurejs"
export const app = new App().command(command({ name: "report", description: "R", handler: (c) => c.defer(async () => "done") }))
// @filename: app.test.ts
// ---cut---
import { expect, test } from "vitest"
import { answer, chatInput } from "composurejs/testing"
import { app } from "./app.tsx"

test("/report defers, then edits", async () => {
  const res = await answer(app, chatInput("report"))
  expect(res.body).toEqual({ type: 5 })
  const [edit] = await res.settle()
  expect(edit).toMatchObject({ method: "PATCH", json: { content: "done" } })
})
```

To go on from what the user sees then, use `await res.final()`: the message last sent or edited, whether that is the edited original, a follow-up, or the clicked message. It is a response like any other, so you can read and click it. `await res.messages()` returns all of them when there are several.

```tsx twoslash
// @filename: app.tsx
import { App, Button, command, Row, Text } from "composurejs"
const Report = ({ open }: { open: boolean }) => (
  <>
    <Text>{open ? "3 problems" : "Closed"}</Text>
    <Row><Button onClick={() => <Report open={false} />}>Close</Button></Row>
  </>
)
export const app = new App().command(command({ name: "report", description: "R", handler: (c) => c.defer(async () => <Report open />) }))
// @filename: app.test.ts
// ---cut---
import { expect, test } from "vitest"
import { answer, chatInput } from "composurejs/testing"
import { app } from "./app.tsx"

test("the finished report can be closed", async () => {
  const report = await (await answer(app, chatInput("report"))).final()
  expect(report.text).toBe("3 problems")
  const closed = await answer(app, report.click("Close"))
  expect(closed.text).toBe("Closed")
})
```

## Discord's replies, events and scheduled work

Pass `{ transport: new MockTransport().reply(200, {..}) }` to `answer` to script Discord's replies. `sendEvent(app, webhookEvent("ENTITLEMENT_CREATE", data))` delivers a Webhook Event and returns its `status` and the `requests` your bot made.

`runApp(app, fn)` runs the function you hand to `app.run`, with the same stand-ins:

```tsx twoslash
// @filename: app.ts
import { App, type EventContext } from "composurejs"
import { createMessage } from "composurejs/rest"
export const app = new App()
export const goodMorning = async (c: EventContext) => void (await createMessage(c.bot, "5", "Good morning"))
// @filename: app.test.ts
// ---cut---
import { expect, test } from "vitest"
import { runApp } from "composurejs/testing"
import { app, goodMorning } from "./app.ts"

test("says good morning", async () => {
  const { requests } = await runApp(app, goodMorning)
  expect(requests).toMatchObject([{ path: "/channels/5/messages", json: { content: "Good morning" } }])
})
```
