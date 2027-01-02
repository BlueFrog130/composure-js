---
title: "Middleware and permissions for Discord bots"
description: "Run code around Discord commands, button clicks and modal submits: guards, timing, shared variables, error handling and permission checks."
---

# Middleware

Middleware runs around your handlers, as in Hono. `next()` resolves to the handler's answer. Return that answer (or nothing) to pass it on, or return something else to replace it.

```tsx twoslash
import { App, command, Ephemeral, middleware } from "composurejs"
const ban = command({ name: "ban", description: "Ban", handler: () => "Banned" })
// ---cut---
const guildOnly = middleware((c, next) => (c.guildId ? next() : Ephemeral("Run this in a server.")))

const timing = middleware(async (c, next) => {
  const start = Date.now()
  const answer = await next()
  console.info({ msg: "answered", ms: Date.now() - start, type: c.interaction.type })
  return answer
})

const moderation = new App().use(guildOnly).command(ban)
export const app = new App().use(timing).route(moderation)
```

## Which Commands it covers

An App's middleware covers every Command it lists, whether `.use` comes before or after them. A nested App's runs inside its parents' and covers only its own Commands: `guildOnly` above guards `/ban` but no other Command.

## Autocomplete

It also runs for each suggestion request of its Commands' [autocomplete](./commands#autocomplete), about one per key pressed. A guard is useful there, as it keeps suggestions private too: a message it returns instead of calling `next` is not shown, and the user gets no suggestions. Skip what should happen once per Command, such as counting uses:

```tsx twoslash
import { middleware } from "composurejs"
declare function countUse(command: string): Promise<void>
// ---cut---
const usage = middleware((c, next) => {
  if (c.interaction.type === 2) c.waitUntil(countUse(c.interaction.data.name)) // 2: a Command; 3: a click; 4: autocomplete; 5: a modal submit
  return next()
})
```

## Clicks and modal submits

These run the middleware of the Command whose answer rendered them, and keep it for whatever they render next. `guildOnly` above also guards the buttons `/ban` answers with, and the buttons those buttons render. Messages sent outside any Command (from a Webhook Event, or with a `BotClient` you built yourself) run the root App's middleware. If the Command is later removed, its old buttons answer "This message is outdated.".

## Errors

Errors thrown in middleware reach the [Error Renderer](./responses#errors) like handler errors.

## Variables

Values for later middleware and handlers go on `c`, typed through [the bot's `Env`](./commands#typing-c-env-and-c-data):

```tsx twoslash
import { App, command, middleware } from "composurejs"
// ---cut---
declare module "composurejs" {
  interface Register {
    Env: { Variables: { locale: "en" | "fr" } }
  }
}

const locale = middleware((c, next) => {
  c.set("locale", c.locale?.startsWith("fr") ? "fr" : "en")
  return next()
})

export const app = new App()
  .use(locale)
  .command(command({ name: "hi", description: "Hi", handler: (c) => (c.var.locale === "fr" ? "Salut !" : "Hi!") }))
```

## Permissions

`c.can` checks the invoking member's permissions in the channel, `c.appCan` the bot's. Both need every flag given; Administrator has them all, and outside a server `c.can` is false:

```tsx twoslash
import { App, command, Ephemeral, middleware, Permission } from "composurejs"
const ban = command({ name: "ban", description: "Ban", handler: () => "Banned" })
// ---cut---
const modsOnly = middleware((c, next) => (c.can(Permission.BanMembers) ? next() : Ephemeral("Mods only.")))

export const moderation = new App().use(modsOnly).command(ban)
```

[Security](./security) has more on who may do what. Discord's `defaultMemberPermissions` hides a Command from members without the permissions, but anyone who can see a message can press its buttons. A guard like `modsOnly` covers both: the Command and every button it renders.
