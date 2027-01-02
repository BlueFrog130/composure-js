---
title: "Create a Discord bot in TypeScript"
description: "Create a Discord bot with composurejs: scaffold it, connect it to Discord, then write your first slash command and a button that counts."
---

# Getting started

composurejs is a web framework for Discord. When someone uses a command or presses a button, Discord sends your bot an HTTP request, called an Interaction, and your bot's response is what they see.

This page takes you from an empty folder to a counter you can press in Discord. You need Node 22.19 or later (22.12 for a bot that will run on Node or Bun), pnpm, and a Discord server you can add a bot to.

## Create a bot

```sh
pnpm create composurejs my-bot
```

It asks where the bot will run: Cloudflare Workers, Node or Bun. The bot is the same for all three, with `/ping`, `/greet`, a `/counter` with buttons, and tests.

## Connect it to Discord

1. In the [Developer Portal](https://discord.com/developers/applications), create an application. This is your Dev Application. Use a separate application for the bot you deploy. Add its bot to a test server by opening `https://discord.com/oauth2/authorize?client_id=<Application ID>&scope=bot+applications.commands`.
2. `pnpm create composurejs` asks for the Dev Application's id (General Information → Application ID) and the test server's id (Developer Mode → right-click the server → Copy Server ID), and writes them into `vite.config.ts`. If you skipped them, fill them in there:

```ts twoslash
import composure from "@composurejs/vite"
// ---cut---
composure({
  dev: {
    application: "1100146565504565411",
    guild: "798662131062931547",
  },
})
```

3. Copy `.env.example` to `.env.local` and fill in the Dev Application's secrets:

| Variable | Where it comes from |
|---|---|
| `DISCORD_PUBLIC_KEY` | General Information → Public Key |
| `DISCORD_TOKEN` | Bot → Token |

4. Run `pnpm dev`, then type `/counter` in Discord and press the button.

If nothing answers, `pnpm exec composure doctor --mode development` checks the env file, the key, the token, the server and the App, and says what to fix.

`pnpm dev` opens a tunnel to your machine, tells Discord to send the Dev Application's Interactions there, and updates the Commands in your test server each time you save. [Local development](./local-dev) covers each step.

Production's secrets go in `.env.production.local`, which `pnpm dev` never reads. The bot's `README.md` lists every step of the first deploy for its platform ([Deploying](./deploying)).

## Your first command

A Command is an object with a name, its options and a handler. The App lists the Commands your bot has:

```tsx twoslash
import { App, command, option } from "composurejs"

export const greet = command({
  name: "greet",
  description: "Greet someone",
  options: { user: option.user("Who to greet") },
  handler: (c, { user }) => {
    //           ^?


    return `${c.user.username} waves at ${user.displayName}`
  },
})

export const app = new App().command(greet)
```

<DiscordMessage command="greet">ada waves at Grace</DiscordMessage>

The handler's second argument is typed from `options`. You asked for a user, so `user` is one, with a `displayName`. Hover anything in these snippets to see its type.

What the handler returns is the answer. It can be a string, as here, or JSX, a modal or a [deferred reply](./deferring). [Responses](./responses) lists them all.

## Your first button

`onClick` takes a function, and the JSX it returns replaces the message:

```tsx twoslash
import { Button, Container, Row, Text } from "composurejs"
// ---cut---
export const Counter = ({ count }: { count: number }) => (
  <Container>
    <Text>## Count: {count}</Text>
    <Row>
      <Button onClick={() => <Counter count={count + 1} />}>+1</Button>
    </Row>
  </Container>
)
```

If you know React, note that `Counter` keeps no state and nothing re-renders. Each click is a new request, and `count` comes back with it, stored in the button. [Handlers and Views](./views) shows how that works and what a handler can read.

## Next

- [Commands](./commands): options, choices, autocomplete and subcommands.
- [Components](./components): every tag, and Discord's limits.
- [Testing](./testing): send your bot a signed Interaction and check the answer.
- [Deploying](./deploying): build it and publish the Commands.
- [Recipes](./recipes): pagination, confirmation, files and polls, ready to copy.
- [Coming from discord.js](./from-discordjs): what replaces what.

If you work with a coding agent, give it [llms.txt](https://bluefrog130.github.io/composure-js/llms.txt), an index of this guide in Markdown, or [llms-full.txt](https://bluefrog130.github.io/composure-js/llms-full.txt), all of it in one file.
