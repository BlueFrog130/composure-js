---
title: "Move a Discord bot from discord.js to composurejs"
description: "What replaces discord.js builders, embeds, collectors and deploy scripts, what still needs the gateway, and how to switch an existing bot over and back."
---

# Coming from discord.js

discord.js keeps a connection to Discord open (the gateway) and handles events as they arrive. A composurejs bot has no connection: Discord sends it an HTTP request for each Command, click and modal. So there is no `client`, no login, no cache and no process that must stay up.

## What needs the gateway

An HTTP bot is not told about messages, reactions, members joining, or voice, and it doesn't show as online. If your bot uses `messageCreate`, `guildMemberAdd`, voice or a status, keep a discord.js process for those. Both can run for one application: give composurejs the Interactions, and keep everything else where it is.

## What replaces what

| discord.js | composurejs |
|---|---|
| `new SlashCommandBuilder()` and its `execute` | [`command({ .. })`](./commands), definition and handler in one |
| `interaction.options.getUser("user")` | `user`, from the handler's second argument, typed |
| `ContextMenuCommandBuilder` | [`userCommand`, `messageCommand`](./commands#context-menu-commands) |
| `interaction.reply("..")` | `return ".."` |
| `flags: MessageFlags.Ephemeral` | [`return c.ephemeral(..)`](./responses) |
| `deferReply()`, then `editReply(..)` | [`return c.defer(async () => ..)`](./deferring) |
| `followUp(..)` | [`c.client.followup(..)`](./rest) |
| `EmbedBuilder` | `<Container>`, or [embeds as they are](./recipes#embeds) |
| `ActionRowBuilder`, `ButtonBuilder`, `StringSelectMenuBuilder` | [`<Row>`, `<Button>`, `<StringSelect>`](./components) |
| `ModalBuilder`, `showModal`, `awaitModalSubmit` | [`return <Modal onSubmit={..}>`](./views#selects-and-modals) |
| `AttachmentBuilder` | [`upload(name, data)`](./responses#files) |
| `createMessageComponentCollector`, `awaitMessageComponent` | [`onClick`, `onSelect`](#collectors) |
| `userMention`, `time`, `escapeMarkdown` | [`mention.user`, `timestamp`, `escapeMarkdown`](./components#text-and-line-breaks) |
| `interaction.memberPermissions.has(..)` | [`c.can(..)`](./middleware#permissions) |
| `channel.send(..)`, `member.roles.add(..)` | [`createMessage(c.bot, ..)`, `addMemberRole(c.bot, ..)`](./rest) |
| `client.guilds.cache` | nothing is cached: ask through [REST](./rest) |
| a `deploy-commands.js` with `REST.put` | [`composure sync`](./deploying#sync) |

## Collectors

A collector listens for clicks in memory, so it stops at its timeout or at a restart, and the buttons go dead. Here the click comes to the button's own handler, whenever it happens, with the values the handler read:

```js
// discord.js
const reply = await interaction.reply({ content: "Delete it?", components: [row], withResponse: true })
const collector = reply.resource.message.createMessageComponentCollector({ time: 60_000 })
collector.on("collect", async (i) => {
  if (i.user.id !== interaction.user.id) return i.reply({ content: "Not yours", flags: MessageFlags.Ephemeral })
  await remove(id)
  await i.update({ content: "Deleted", components: [] })
})
```

```tsx twoslash
import { Button, Row, Text } from "composurejs"
declare function remove(id: string): Promise<void>
// ---cut---
// composurejs
export const AskDelete = ({ id, owner, asked }: { id: string; owner: string; asked: number }) => (
  <>
    <Text>Delete it?</Text>
    <Row>
      <Button
        style="danger"
        onClick={async (c) => {
          if (c.user.id !== owner) return c.ephemeral("Not yours")
          if (Date.now() - asked > 60_000) return <Text>Too late.</Text>
          await remove(id)
          return <Text>Deleted</Text>
        }}
      >
        Delete
      </Button>
    </Row>
  </>
)
```

- State a collector kept in variables goes in the props, so in the button, or in a [database](./storage) when it is large or shared.
- A `time` limit becomes a captured time, when you want one at all.
- To gather several people's clicks (a poll, a giveaway), write each to a database as it arrives.

## Buttons on old messages

Buttons answered by a collector went dead with it, so there is nothing to keep. Buttons you answered in `interactionCreate`, by their `custom_id`, can go on working. [`app.onCustomId`](./views#buttons-from-another-library) gets the ids composurejs didn't write:

```tsx twoslash
import { App, Button, Row } from "composurejs"
import { addMemberRole } from "composurejs/rest"
// ---cut---
const RoleMenu = ({ role }: { role: string }) => (
  <Row>
    <Button
      onClick={async (c) => {
        await addMemberRole(c.bot, c.guildId!, c.user.id, role)
        return c.ephemeral("Done!")
      }}
    >
      Get the role
    </Button>
  </Row>
)

export const app = new App().onCustomId(async (c, id) => {
  const [action, role] = id.split(":") // "role:234567890123456789", as the old bot wrote it
  if (action !== "role" || !role) return undefined
  await addMemberRole(c.bot, c.guildId!, c.user.id, role)
  return <RoleMenu role={role} /> // the message now has a composurejs button
})
```

Answering with a View replaces the old message, so each one moves over at its first click. Return `c.ephemeral(..)` to leave it as it is. The old ids are text from an old version of your code: check them as you would any input.

## Switching an existing bot

The URL of your bot is the switch. Once an application has an Interactions Endpoint URL, Discord sends its Interactions there and no longer over the gateway: all of them, so every Command has to be ready.

1. Start a bot with [`pnpm create composurejs`](./getting-started), on a development application, and bring your Commands over. Keep their names, so nothing changes for users, and answer the [buttons on old messages](#buttons-on-old-messages).
2. Deploy it with your existing application's public key and token. Nothing calls it yet.
3. Look at `composure sync --check`. Sync makes Discord's Commands the same as the App's, so it **deletes** each one you haven't brought over.
4. Run `composure sync`, then [`composure endpoint <url>`](./deploying#the-endpoint). The new bot now answers.

To go back, clear the Interactions Endpoint URL in the Developer Portal. Interactions then reach the discord.js process again, which also needs its own Commands deployed if they differ.
