---
title: "Discord slash commands in TypeScript"
description: "Define Discord slash commands with typed options, choices, autocomplete, subcommand groups, context menu commands and localizations."
---

# Commands

`command({ .. })` holds what Discord needs to show the Command and the function that answers it. The handler's arguments are typed from the options.

## Options

```tsx twoslash
import { command, defineChoices, option } from "composurejs"

const Flavor = defineChoices({ chocolate: "Chocolate chip", oat: "Oatmeal raisin" })

export const cookie = command({
  name: "cookie",
  description: "Give someone a cookie",
  options: {
    user: option.user("Who gets it"),
    flavor: option.string("Flavor").choices(Flavor),
    count: option.integer("How many", { min: 1, max: 12 }).optional(),
  },
  handler: (c, { user, flavor, count = 1 }) => {
    //                 ^?


    return `${user.displayName} gets ${count} ${flavor} cookies`
  },
})
```

<DiscordMessage command="cookie">Grace gets 3 oat cookies</DiscordMessage>

Option builders: `option.string`, `integer`, `number`, `boolean`, `user`, `channel` (with `types`, such as `[ChannelType.GuildText]`), `role`, `mentionable` and `attachment`. Values arrive resolved:

- A `user` is the user, plus their server `member` data and a `displayName` (nickname, else display name, else username).
- A `channel`, `role` or `attachment` is the object Discord resolved with the Interaction.

`.optional()` makes a value possibly `undefined`. You may list Options in any order: required ones are sent first automatically, as Discord requires.

`.choices(..)` restricts a value to a fixed set and narrows its type (`"chocolate" | "oat"` above). `defineChoices` takes `{ value: "Shown name" }` for strings, or `[{ name, value }]` for numbers. The same Choices work for selects and radio groups.

## Autocomplete

Suggest values while the user types by declaring it on the Option:

```tsx twoslash
import { command, option } from "composurejs"
const TOPPINGS = ["sprinkles", "sea salt", "icing"]
// ---cut---
export const topping = command({
  name: "topping",
  description: "Pick a topping",
  options: {
    name: option.string("Topping").autocomplete((c, input) => TOPPINGS.filter((t) => t.startsWith(input.toLowerCase()))),
  },
  handler: (c, { name }) => `You picked ${name}`,
})
```

The handler gets the partial `input` and the raw values of the other Options filled in so far. It may return Choices or bare values; at most 25 are sent. If it throws, the error is logged and the user sees no suggestions.

## Groups

```tsx twoslash
import { command, group, option } from "composurejs"
// ---cut---
const ban = command({ name: "ban", description: "Ban a member", options: { user: option.user("Who") }, handler: (c, { user }) => `Banned ${user.username}` })
const add = command({ name: "add", description: "Add a role", options: { role: option.role("Role") }, handler: (c, { role }) => `Added ${role.name}` })

export const admin = group({
  name: "admin",
  description: "Admin tools",
  defaultMemberPermissions: "0", // hidden from everyone but admins
  subcommands: [ban, group({ name: "role", description: "Roles", subcommands: [add] })],
})
```

This gives `/admin ban` and `/admin role add`. Groups nest one level deep, as in Discord. Settings only a top-level Command can have (`contexts`, `integrationTypes`, `scope`, `defaultMemberPermissions`, `nsfw`) are rejected on subcommands.

## Context menu Commands

```tsx twoslash
import { messageCommand, userCommand } from "composurejs"
// ---cut---
export const highFive = userCommand({ name: "High five", handler: (c, target) => `🙏 ${target.displayName}` })
export const quote = messageCommand({ name: "Quote", handler: (c, message) => `> ${message.content}` })
```

They appear under right-click → Apps, and get the clicked user or message.

## Activities

An app with [Activities](https://discord.com/developers/docs/activities/overview) enabled has one Entry Point: the Command that opens its Activity from Discord's App Launcher.

```tsx twoslash
import { App, entryPoint } from "composurejs"
declare const openNow: () => boolean
// ---cut---
export const launch = entryPoint({
  name: "Launch",
  description: "Play together",
  handler: (c) => (openNow() ? c.launchActivity() : c.ephemeral("Back at 8!")),
})

export const app = new App().command(launch)
```

- With a function, the bot answers: with `c.launchActivity()`, or anything else a handler can return. With `handler: "discord"`, Discord launches the Activity and posts a message about it without asking the bot.
- It is always global, so it takes no `scope` and is left out of [dev Sync](./local-dev#options) and `--guild`. To try it, sync the Dev Application with `composure sync --mode development`.
- Discord creates an Entry Point named "Launch" by itself when you enable Activities. If your App defines none, Sync keeps that one. If it does, yours replaces it.

`c.launchActivity()` also answers any other Command, a click or a modal submit. Like a modal, an Activity cannot launch after a [deferral](./deferring#auto-defer).

## Where a Command is available

| Setting | Meaning |
|---|---|
| `contexts: ["guild", "botDm", "privateChannel"]` | Where it can be used. |
| `integrationTypes: ["guildInstall", "userInstall"]` | Whether it needs the bot in the server, or works wherever the user installed the app. |
| `scope: "dev"` | Sync sends it to the guilds in `COMPOSURE_SCOPE_DEV` instead of globally ([Deploying](./deploying#scopes)). |
| `defaultMemberPermissions` | Permissions members need by default (`"0"`: admins only). |

## Localizations

Discord shows a Command's name, description, Options and Choices in the user's language when the definition carries them. `localizations` holds them by locale, shaped like the Command; Sync publishes them:

```tsx twoslash
import { command, defineChoices, option } from "composurejs"
// ---cut---
const Flavor = defineChoices({ choc: "Chocolate", oat: "Oatmeal" })

export const cookie = command({
  name: "cookie",
  description: "Give someone a cookie",
  options: { user: option.user("Who gets it"), flavor: option.string("Flavor").choices(Flavor) },
  localizations: {
    fr: {
      name: "biscuit",
      description: "Donner un biscuit",
      options: { user: { name: "qui", description: "Qui le reçoit" }, flavor: { name: "parfum", choices: { choc: "Chocolat", oat: "Avoine" } } },
    },
  },
  handler: (c, { user, flavor }) => `${user.displayName} gets a ${flavor} cookie`,
})
```

- Locales are Discord's (`"fr"`, `"en-GB"`, `"pt-BR"`, ...), and `options` is keyed by the Options you defined, so a typo is a type error. Choices are keyed by value.
- Localized names follow the same rules as the originals (lowercase for chat input Commands and Options) and are checked when the Command is defined.
- The handler still receives Options under their original names.
- Groups, subcommands and context menu Commands take `localizations` for their own name (and description): `group({ .., localizations: { fr: { name: "administration" } } })`.
- Translations kept in JSON files fit as they are: `localizations: { fr: frCookie }`.

The text of your answers is yours to translate: `c.locale` is the user's locale.

## Listing Commands on an App

```tsx twoslash
import { App, command } from "composurejs"
const ping = command({ name: "ping", description: "Pong", handler: () => "Pong!" })
const moderation = new App()
// ---cut---
export const app = new App().command(ping).route(moderation)
```

Apps nest with `.route(..)`, so a module can own its Commands and the root lists the module. Discord's rules are checked when a Command is defined. These include lowercase names, length limits, at most 25 Options, unique Choice names, number limits that fit the Option's type, and choices and autocomplete not used together. Rules across the whole tree, such as a Command listed twice, are checked when the App is first built. Put `app.check()` in a test to catch both before deploying. What only shows across everything sent to one place is checked by [Sync](./deploying#sync) before it sends anything: at most 8,000 characters per Command (names, descriptions and string Choice values, each at its longest translation), 100 chat input Commands, and 15 user and 15 message Commands.

## Typing `c.env` and `c.data`

Out of the box `c.env` and `c.data` are untyped. Declare your bot's `Env` (the platform bindings, Bot Data and middleware Variables) once, in any file of the bot, and every handler has it: Commands, buttons, selects, modals, autocomplete, middleware and the App's own options.

```tsx twoslash
import { App, Button, command, Row } from "composurejs"
// ---cut---
declare module "composurejs" {
  interface Register {
    Env: { Bindings: { GREETING: string }; Data: { emoji: string } }
  }
}

export const hello = command({
  name: "hello",
  description: "Hello",
  handler: (c) => (
    <Row>
      <Button onClick={(c) => c.reply(c.env.GREETING)}>{c.data.emoji}</Button>
    </Row>
  ),
})

export const app = new App({ data: () => ({ emoji: "👋" }) }).command(hello)
```

On Workers, `wrangler types` writes the type of your bindings: `Env: { Bindings: Env }`. A function of your own takes `c: ComponentContext`, `CommandContext` or `ModalContext`, without a type argument.

One program has one `Register`. Code that serves several bots can bind an `Env` of its own with `createFactory<BotEnv>()`, which returns `command`, `group`, `middleware`, `app` and the rest; handlers on buttons, selects and modals there need `(c: ComponentContext<BotEnv>) => ..`.
