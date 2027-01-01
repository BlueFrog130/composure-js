---
title: "Deferring slow Discord Interactions"
description: "Discord waits 3 seconds for an answer. Use c.defer or Auto Defer to show a loading state, then edit the message when slow work finishes."
---

# Deferring

Discord waits 3 seconds for an answer. For anything slower, `c.defer` answers right away with a loading state, then edits the message with the result:

```tsx twoslash
import { command, Text } from "composurejs"
declare function buildReport(user: string): Promise<string>
// ---cut---
export const report = command({
  name: "report",
  description: "A slow report",
  handler: (c) =>
    c.defer(async () => {
      const text = await buildReport(c.user.id)
      return <Text>{text}</Text>
    }),
})
```

The work runs as **Background Work** after the answer is sent:

- **Workers:** through `ctx.waitUntil`, which allows about 30 seconds after the response. Longer jobs belong in a Queue or Workflow.
- **Node and Bun:** on tracked promises, awaited on shutdown for up to 30 seconds.

## Ephemeral

Discord decides whether a deferred reply is ephemeral when you defer, so you choose then too:

```tsx twoslash
import { command } from "composurejs"
// ---cut---
export const quiet = command({
  name: "quiet",
  description: "A private, slow answer",
  handler: (c) => c.defer(async () => "Only you see this", { ephemeral: true }),
})
```

Returning `c.ephemeral(..)` or `<Message ephemeral>` from work deferred publicly is an error, and nothing private is sent.

## Updating a component's message

From a click, `c.deferUpdate` acknowledges without changing anything, then edits the clicked message with the result:

```tsx twoslash
import { Button, Row, Text } from "composurejs"
declare function refresh(): Promise<number>
// ---cut---
export const Refresh = () => (
  <Row>
    <Button onClick={(c) => c.deferUpdate(async () => <Text>Refreshed: {await refresh()}</Text>)}>Refresh</Button>
  </Row>
)
```

`c.reply(..)` and `c.ephemeral(..)` from that work arrive as a new message and leave the clicked one alone. Return nothing to change nothing. Only a click, or a modal opened from one, has a message to update.

## When the work fails

A failure is logged, and the [Error Renderer](./responses#errors) produces what the user sees:

- After `c.defer`, that output replaces the loading message. If it is ephemeral and the loading message is public, the loading message is deleted and the output sent privately.
- After `c.deferUpdate`, it is sent as an ephemeral follow-up, so the component's message keeps its state.

Background Work can reach Discord before the deferred reply is registered. For the first few seconds of an Interaction, `c.client` sends edits, follow-ups and deletes of the original response again when Discord answers 404.

On a platform without `waitUntil`, the work starts once Discord has the loading message.

## Auto Defer

If a handler hasn't answered 2 seconds after the request arrived, composurejs defers for it: a Command gets the loading state, a click or a modal submit from a message is acknowledged without changing anything. When the handler returns, its answer is edited in, as if it had called `c.defer` itself:

```tsx twoslash
import { command, Text } from "composurejs"
declare function search(query: string): Promise<string>
// ---cut---
export const lookup = command({
  name: "lookup",
  description: "Usually fast, sometimes not",
  handler: async () => <Text>{await search("cookies")}</Text>, // deferred only when it is slow
})
```

- Discord fixes whether the loading state is ephemeral, so an Auto Defer is public. If the answer then turns out ephemeral, the public loading message is deleted and the answer is sent privately, and a warning suggests `autoDefer: "ephemeral"` on that Command, which makes the loading state private instead.
- A click that answers with `c.reply(..)` gets its new message as a follow-up; the clicked message stays as it was.
- A `<Modal>` cannot open, and an Activity cannot launch, after deferring. Do it first, before any slow work, or set `autoDefer: false` on the Command.
- Change the threshold with `new App({ autoDefer: { after: 2500 } })`, turn it off with `new App({ autoDefer: false })`, or per Command with `autoDefer: false`. A Group's setting covers its subcommands unless they or a nested Group set their own. Clicks follow the Command or subcommand that first rendered the button.
- Autocomplete is never deferred: Discord doesn't allow it.

For work you know is slow, use `c.defer`: it answers at once, and you choose whether the reply is ephemeral.
