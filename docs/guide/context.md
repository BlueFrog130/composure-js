---
title: "The Context of a Discord Interaction"
description: "What c holds in every handler: the user and member, the server and channel, permissions, entitlements, the raw Interaction, and work to run after answering."
---

# The Context

Every handler and Middleware gets `c`, the Context: what Discord sent, and the ways to answer.

```tsx twoslash
import { command } from "composurejs"
// ---cut---
export const whoami = command({
  name: "whoami",
  description: "What the bot knows about you",
  handler: (c) => {
    const where = c.guildId ? `in server ${c.guildId}` : "in a DM"
    return c.ephemeral(`You are ${c.user.username}, ${where}, and you read ${c.locale}.`)
  },
})
```

| | |
|---|---|
| `c.user` | Who used the Command or pressed the button. Always set. |
| `c.member` | The same user as a [member of the server](#the-member); `undefined` in DMs. |
| `c.guildId`, `c.channelId` | Where. `guildId` is `undefined` in DMs. |
| `c.locale` | The user's language in Discord, such as `"en-US"` or `"fr"`. |
| `c.can(..)`, `c.appCan(..)` | Whether the member, or the bot, has [permissions](./middleware#permissions) in this channel. |
| `c.entitlements` | What the user or the server [bought](#entitlements). |
| `c.interaction`, `c.raw` | The Interaction itself: [typed, or as sent](#the-interaction). |
| `c.env`, `c.data` | Bindings and secrets, and your [Bot Data](./platforms#credentials-and-bot-data). [Typing them](./commands#typing-c-env-and-c-data) |
| `c.var`, `c.get(..)`, `c.set(..)` | Middleware [Variables](./middleware#variables), for this Interaction only. |
| `c.client`, `c.bot` | The two [REST](./rest) clients. |
| `c.log` | The [logger](./logging), tagged with this Interaction. |
| `c.ephemeral(..)`, `c.reply(..)`, `c.launchActivity()` | [Answers](./responses#what-you-can-return). |
| `c.defer(..)`, `c.deferUpdate(..)` | Answers that finish [later](./deferring). |
| `c.waitUntil(..)` | Work that [outlives the answer](#work-after-the-answer). |

Clicks, selects, modal submits and autocomplete get the same `c` as Commands. An [Event Handler](./events) has no Interaction, so its `c` has only `env`, `data`, `log`, `bot` and `waitUntil`.

## The member

`c.member` is Discord's member object: `nick`, `roles` (role ids), `joined_at`, and so on. Check permissions with `c.can`, which reads the ones Discord computed for this channel, and use `roles` when your bot gives a role a meaning of its own:

```tsx twoslash
import { command, mention } from "composurejs"
const DJ = "234567890123456789"
// ---cut---
export const skip = command({
  name: "skip",
  description: "Skip this song",
  contexts: ["guild"],
  handler: (c) => (c.member?.roles.includes(DJ) ? "Skipped." : c.ephemeral(`Only ${mention.role(DJ)} can skip.`)),
})
```

The member is who clicked, not who ran the Command that sent the button. To keep a button to one person, [capture their id](./views) and compare it with `c.user.id`.

## Entitlements

For apps that sell [SKUs](https://discord.com/developers/docs/monetization/overview), `c.entitlements` lists what the user or the server holds. Offer the SKU to those who don't with a premium button, which opens Discord's purchase dialog and needs no handler:

```tsx twoslash
import { Button, command, Message, Row, Text } from "composurejs"
const PREMIUM = "345678901234567890" // the SKU's id
// ---cut---
export const forecast = command({
  name: "forecast",
  description: "Ten days of weather",
  handler: (c) =>
    c.entitlements.some((e) => e.sku_id === PREMIUM) ? (
      <Text>Sunny, ten times.</Text>
    ) : (
      <Message ephemeral>
        <Text>Forecasts are part of Premium.</Text>
        <Row>
          <Button skuId={PREMIUM} />
        </Row>
      </Message>
    ),
})
```

To learn of a purchase when it happens, handle the [Webhook Event](./events) `ENTITLEMENT_CREATE`.

## The Interaction

`c.interaction` is what Discord sent, typed by its kind: a Command's has `data.name`, a click's has the clicked `message`.

```tsx twoslash
import { Button, Row } from "composurejs"
// ---cut---
export const Which = () => (
  <Row>
    <Button onClick={(c) => c.ephemeral(`This is message ${c.interaction.message.id}`)}>Which message is this?</Button>
  </Row>
)
```

`c.raw` is the same object without types, for a field Discord added after this version of composurejs:

```ts twoslash
import type { Context } from "composurejs"
declare const c: Context
// ---cut---
const added = c.raw["some_new_field"]
//    ^?
```

Don't log either one: they hold the [Interaction's token](./security#secrets).

## Work after the answer

`c.waitUntil(promise)` keeps the Worker or server running for work the user doesn't wait for, and logs it if it fails:

```tsx twoslash
import { command } from "composurejs"
declare function countUse(name: string): Promise<void>
// ---cut---
export const ping = command({
  name: "ping",
  description: "Check the bot is alive",
  handler: (c) => {
    c.waitUntil(countUse("ping"))
    return "Pong!"
  },
})
```

When the user does wait for the result, use [`c.defer`](./deferring), which shows a loading state and edits the answer in.

`c.waitUntil` needs a platform that keeps running once the answer is sent. Workers and the Default Server do. Where the App gets [no `waitUntil`](./serverless), as on AWS Lambda, nothing waits for the promise: `await` the work before you return.
