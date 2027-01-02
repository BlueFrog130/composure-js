---
title: "Deploy a Discord bot to Workers, Node or Bun"
description: "Build a Discord bot with Vite for Cloudflare Workers, Node or Bun, sync its slash commands, and keep buttons on old messages working across deploys."
---

# Deploying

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

Set the production secrets on the platform (`wrangler secret put DISCORD_PUBLIC_KEY`, ...) and the application's Interactions Endpoint URL in the Developer Portal.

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
