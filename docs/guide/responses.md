---
title: "Responding to Discord Interactions"
description: "What a composurejs handler can return: text, JSX, ephemeral messages, files and message settings, and what the user sees when a handler throws."
---

# Responses

Whatever a handler returns is the answer. This one returns a message only the person who ran the Command can see:

```tsx twoslash
import { command, Container, Text } from "composurejs"
// ---cut---
export const secret = command({
  name: "secret",
  description: "Only you can see this",
  handler: (c) =>
    c.ephemeral(
      <Container accentColor={0x5865f2}>
        <Text>## The answer is {6 * 7}</Text>
      </Container>,
    ),
})
```

<DiscordMessage command="secret" ephemeral>
<div class="dc-container dc-blurple"><div class="dc-heading">The answer is 42</div></div>
</DiscordMessage>

## What you can return

| Return | Discord shows |
|---|---|
| a string | a message with that text, up to 2000 characters |
| JSX (`<Container>..</Container>`) | a Components V2 message, checked against [Discord's limits](./components#limits) |
| `c.ephemeral(x)` / `Ephemeral(x)` | `x`, visible only to the user who invoked it |
| a `<Modal>` | the modal, opened |
| `c.launchActivity()` | the app's [Activity](./commands#activities), launched |
| `c.defer(..)` | a loading state, then the result ([Deferring](./deferring)) |
| from a click: markup | the clicked message, updated ([Handlers](./views)) |
| from a click: `c.reply(x)` | a new message instead |
| a raw `InteractionResponse` | exactly that, as an escape hatch |

## Message settings

Wrap the JSX in `<Message>` to set who gets pinged or to skip the notification:

```tsx twoslash
import { command, mention, Message, Text } from "composurejs"
// ---cut---
export const announce = command({
  name: "announce",
  description: "Announce quietly",
  handler: (c) => (
    <Message suppressNotifications allowedMentions={{ parse: [] }}>
      <Text>Release notes are out, {mention.user(c.user)}</Text>
    </Message>
  ),
})
```

### Who a message pings

Messages ping users only: a `<@id>` in the text does, a role or `@everyone` shows but pings nobody. That holds for everything the bot sends, `c.client` and `c.bot` included, so text a user typed can't ping a whole server. To ping a role, name it on the message with `allowedMentions={{ parse: ["users"], roles: [roleId] }}`. To change the default for the whole bot, set it on the App:

```tsx twoslash
import { App } from "composurejs"
// ---cut---
export const app = new App({ allowedMentions: { parse: [] } }) // pings nobody
```

## Files

`upload(name, data)` attaches a file. Pass it as the `src` of `<File>`, `<Thumbnail>` or `<Item>`, and it is sent with the message and referenced as `attachment://<name>`:

```tsx twoslash
import { command, File, Text, upload } from "composurejs"
// ---cut---
export const report = command({
  name: "export",
  description: "Export as CSV",
  handler: () => (
    <>
      <Text>Your export</Text>
      <File src={upload("export.csv", "name,score\nAda,7", { contentType: "text/csv" })} />
    </>
  ),
})
```

An answer with files is sent through Discord's callback endpoint, and the HTTP request itself is answered with 202.

## Errors

`throw new UserError("..")` shows that message to the user, ephemeral. Any other error is logged, with its `cause` chain, and the user sees "Something went wrong.". To customize what users see, set an Error Renderer. It also handles failures in [deferred work](./deferring):

```tsx twoslash
import { App, Text, UserError } from "composurejs"
// ---cut---
export const app = new App().onError((error, c) =>
  error instanceof UserError ? <Text>⚠️ {error.message}</Text> : <Text>Something broke. We've been told.</Text>,
)
```

Its output is always ephemeral, except when it replaces the loading message of a public `c.defer`. If it throws, or returns something Discord would reject, the user sees the default message. At most one App in a tree may set `onError`.
