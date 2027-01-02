---
title: "Deploy a Discord bot to Workers, Node or Bun"
description: "Build a Discord bot with Vite for Cloudflare Workers, Node or Bun, sync its slash commands, and keep buttons on old messages working across deploys."
---

# Deploying

## The first deploy

The `README.md` of a bot made with `create composurejs` has these steps with its own commands. In short:

1. Create a production application in the [Developer Portal](https://discord.com/developers/applications), apart from your Dev Application, and put its public key and bot token in `.env.production.local`.
2. Give the platform the same two secrets. Workers: `wrangler login`, then `wrangler secret bulk .env.production.local`. Node and Bun: your host's environment settings, or the file itself, which `start` reads.
3. [Build](#build) and deploy. The bot must answer at a public https URL.
4. Tell Discord that URL: [`composure endpoint https://<host>/interactions`](#the-endpoint).
5. Add the bot to a server: open `https://discord.com/oauth2/authorize?client_id=<Application ID>&scope=bot+applications.commands`.
6. Publish the Commands: [`composure sync`](#sync).

If the bot doesn't answer, [`composure doctor`](#composure-doctor) finds what is missing. To deploy every push from then on, see [GitHub Actions](./github-actions); for a container, [Docker](./docker).

## Build

`vite build`. `composure()` compiles Inline Handlers; the plugin next to it decides the output:

| Plugins | Output | Run |
|---|---|---|
| `composure(), cloudflare()` (from `@cloudflare/vite-plugin`) | a Worker and its `wrangler.json` in `dist/` | `wrangler deploy` |
| `composure(), server()` | `dist/index.js`, the [Default Server](./platforms#node-and-bun) or your `entry`, self-contained: dependencies bundled | `node dist/index.js` or `bun dist/index.js` |

```ts
// vite.config.ts for Workers
import { cloudflare } from "@cloudflare/vite-plugin"
import composure from "@composurejs/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [composure(), cloudflare()],
  build: { minify: true }, // bundle size is cold-start time on Workers
})
```

### The Handler Lock

`vite build` writes `composure.handlers.json` next to your config: every handler id the bot ships, where it is, what it captures, and a fingerprint of its code. Commit it. The next build compares the code with it, because buttons already sent depend on two things:

- **The id still exists and captures the same.** Otherwise they answer "This message is outdated.".
- **The id still belongs to the same handler.** A [generated id](./views#ids-deploys-and-named) is a position, so adding, removing or reordering handlers in a component can give it to another one. Old buttons would then run that one: an old **Approve** could delete.

When a change breaks either, a local `vite build` warns, naming each handler, and updates the file, which then shows the change in review. With `CI` set, `vite build` fails instead and writes nothing:

```
Buttons already sent would run another handler, because handlers were added, removed or reordered around these:
  - _gSRbP8h (src/panel.tsx: Panel): now runs the handler at src/panel.tsx:5:22; the one it ran is at src/panel.tsx:6:22: write it as named("_gSRbP8h", ..)
```

Do what it says to keep the buttons working. `named()` takes a generated id only while the lock lists it, and only for a handler that captures the same values:

```tsx
<Button onClick={(c) => remove(c, id)}>Delete</Button>
<Button onClick={named("_gSRbP8h", (c) => approve(c, id))}>Approve</Button>
```

If the change is intended, build locally and commit the updated file.

Editing a handler breaks nothing and only makes the file stale, which CI warns about. Formatting, comments and types are not in the fingerprint. What the build cannot see is one handler replaced by another in the same position, with nothing else changed there: that looks like an edit. Give the new one an id with `named()`. An edit to a component's last handler together with a new one after it looks like an insertion, so CI asks about it; build locally if it was not.

`vite dev` warns as you edit. `composure({ handlerLock: false })` turns it off.

With `server()`, the build fails when the App's module is missing or does not export the App as `app` or default. `composure()` with no plugin next to it fails too, naming the two to choose from.

## The endpoint

```sh
pnpm exec composure endpoint https://my-bot.example.workers.dev/interactions
```

sets the application's Interactions Endpoint URL, where Discord sends Interactions. It uses `DISCORD_TOKEN`, as [Sync](#sync) does, shows the application's name with the old and the new URL, and asks before it changes anything. Without a terminal it needs `--yes`. A bare host gets `/interactions`.

Discord sends the new URL a signed PING before it accepts it, so the bot must be deployed with its public key. When Discord refuses, the message shows the key the bot must have. You can set the same URL by hand in the Developer Portal (General Information → Interactions Endpoint URL).

## Sync

Discord only shows Commands it has stored. `composure sync` (from `@composurejs/cli`) makes them match your App:

```sh
pnpm exec composure sync             # show the plan, ask, apply
pnpm exec composure sync --check     # CI: exit 2 when Discord is out of date
pnpm exec composure sync --yes       # CI deploy: apply without asking
```

It loads your App through Vite (`--app`, else what `composure({ app })` in your Vite config says, else `src/app.tsx`) and compares each Command, by name and type, with what Discord stores, ignoring the defaults Discord fills in. It then shows a plan of creates, updates and deletes. Commands Discord has that your code doesn't are deleted. It needs `DISCORD_TOKEN`: production's, from the environment or `.env.production.local`, which wins over `.env.local` in production mode, the default. `--mode development` skips `.env.production.local`, so it syncs with the Dev Application's token from `.env.local`. In production mode, when `DISCORD_TOKEN` is set in neither the environment nor `.env.production.local`, the one from `.env.local` is used, with a warning.

From your Vite config Sync reads `root`, `resolve` (aliases), `define` and `composure({ app })`, for `--mode`. Other plugins don't run, so modules your Commands import must not need them.

The plan may carry notes, which change nothing by themselves (`--check` still exits 0):

- **An Entry Point is kept.** Discord creates one when you enable [Activities](./commands#activities). It is never deleted.
- **A Command is limited to some `contexts` or `integrationTypes` on Discord, but the code sets none.** Discord fills these in when they are missing, so Sync leaves them alone. To change them, set them in the code.

### Scopes

Commands with `scope: "dev"` go to the guilds listed in `COMPOSURE_SCOPE_DEV=<id>,<id>` instead of globally. Every listed guild is synced, so removing a guild's last Command clears it; guilds no scope lists are never touched. `--guild <id>` sends every Command except the [Entry Point](./commands#activities) to one guild, to try a build out.

## `composure doctor`

```sh
pnpm exec composure doctor                      # production
pnpm exec composure doctor --mode development   # the Dev Application
```

checks what the bot needs to answer, and changes nothing:

- **Env files**: secrets in a file the wrong tool reads, such as a token in `.env`, or a `.dev.vars` that hides `.env.local` from the Worker.
- **Credentials**: the token works, and `DISCORD_PUBLIC_KEY` is the key of the token's application. In development, that is `dev.application`.
- **Servers**: Commands can be synced to each server a [scope](#scopes) lists, or `--guild <id>`, and in development to `dev.guild`. If the bot isn't in one, you get the link that adds it.
- **Endpoint**: the application has an Interactions Endpoint URL, and it isn't one a stopped `vite dev` left.
- **App**: it loads, as Sync loads it.

Each problem comes with its fix. The exit status is 1 when there is one, and 0 when there are only warnings. Secrets are never printed. A deployed Worker's own secrets can't be read back, so on Workers the key is checked only if it is in `.env.production.local` or the environment.
