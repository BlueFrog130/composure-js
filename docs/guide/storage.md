---
title: "Store data in a Discord bot: KV, D1 and cooldowns"
description: "Keep server settings in Workers KV, count points in D1, add a cooldown that works across isolates, and make a purchase or a double click count once."
---

# Storage and cooldowns

Buttons carry [their own state](./views#how-it-works), and a lot of bots need nothing more. Reach for storage when something must outlive its message, or is shared between users.

**A variable in your module is not storage.** On Workers each isolate has its own copy, several run at once, and each ends without notice. On Node and Bun it is lost at every restart, and differs between processes if you run more than one.

On Workers, pick by what must not go wrong:

| | Good for | Know that |
|---|---|---|
| [KV](https://developers.cloudflare.com/kv/) | Settings and caches: read often, written rarely | A change can take 60 seconds or more to show everywhere, and of two writes at the same time the last one wins. Never count in it. |
| [D1](https://developers.cloudflare.com/d1/) | Anything you count, list or must do once: SQL, in one place | Each statement is atomic, but what happens between two statements isn't. |
| [Durable Objects](https://developers.cloudflare.com/durable-objects/) | One thing many people change at once, such as a live game | You write the class that owns it. |

On Node and Bun, use the database you have. The SQL on this page is SQLite's, and Postgres takes the same statements apart from the placeholders.

## Bindings

Create the resources. Wrangler offers to add each to `wrangler.jsonc`:

```sh
pnpm exec wrangler kv namespace create KV
pnpm exec wrangler d1 create my-bot --binding DB
pnpm exec wrangler types   # writes worker-configuration.d.ts, with their types in Env
```

and [tell composurejs](./commands#typing-c-env-and-c-data), which types `c.env` in every handler:

```ts twoslash
// @filename: env.d.ts
interface Env { KV: object; DB: object }
// @filename: app.ts
// ---cut---
// src/app.tsx
import { App } from "composurejs"

declare module "composurejs" {
  interface Register {
    Env: { Bindings: Env }
  }
}

export const app = new App()
```

## KV

A setting per server:

```tsx twoslash
// @filename: env.d.ts
interface KVNamespace { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> }
interface Env { KV: KVNamespace }
// @filename: register.ts
import "composurejs"
declare module "composurejs" {
  interface Register {
    Env: { Bindings: Env }
  }
}
// @filename: reports.tsx
// ---cut---
import { command, mention, option, Permission, Text, UserError } from "composurejs"
import { createMessage } from "composurejs/rest"

export const setReports = command({
  name: "set-reports",
  description: "Choose where reports go",
  contexts: ["guild"],
  defaultMemberPermissions: Permission.ManageGuild,
  options: { channel: option.channel("Where") },
  handler: async (c, { channel }) => {
    if (!c.can(Permission.ManageGuild)) throw new UserError("You need Manage Server for that.")
    await c.env.KV.put(`reports:${c.guildId}`, channel.id)
    return c.ephemeral(`Reports go to ${mention.channel(channel)}, within a minute or so.`)
  },
})

export const report = command({
  name: "report",
  description: "Tell the moderators",
  contexts: ["guild"],
  options: { what: option.string("What happened", { maxLength: 1000 }) },
  handler: async (c, { what }) => {
    const channel = await c.env.KV.get(`reports:${c.guildId}`)
    if (!channel) throw new UserError("This server has no channel for reports yet.")
    await createMessage(c.bot, channel, <Text>{what}</Text>)
    return c.ephemeral("Sent. Thank you!")
  },
})
```

Put the server's id in the key, and answer with the value you wrote rather than reading it back: a read right after a write may still give the old one.

## D1

Tables live in migrations. `pnpm exec wrangler d1 migrations create my-bot points` makes an empty one to fill in:

```sql
CREATE TABLE points (
  guild TEXT NOT NULL,
  user TEXT NOT NULL,
  points INTEGER NOT NULL,
  PRIMARY KEY (guild, user)
);
```

`pnpm exec wrangler d1 migrations apply my-bot --local` runs it for `vite dev`, and `--remote` in production, before you deploy the code that needs it.

Change a number in one statement. Reading it, adding one and writing it back loses points when two people thank the same person at once:

```tsx twoslash
// @filename: env.d.ts
interface D1PreparedStatement { bind(...values: unknown[]): D1PreparedStatement; first<T>(): Promise<T | null> }
interface D1Database { prepare(sql: string): D1PreparedStatement }
interface Env { DB: D1Database }
// @filename: register.ts
import "composurejs"
declare module "composurejs" {
  interface Register {
    Env: { Bindings: Env }
  }
}
// @filename: thank.tsx
// ---cut---
import { command, option, UserError } from "composurejs"

export const thank = command({
  name: "thank",
  description: "Give someone a point",
  contexts: ["guild"],
  options: { user: option.user("Who helped you") },
  handler: async (c, { user }) => {
    if (user.id === c.user.id) throw new UserError("You can't thank yourself.")
    const row = await c.env.DB.prepare(
      `INSERT INTO points (guild, user, points) VALUES (?1, ?2, 1)
       ON CONFLICT (guild, user) DO UPDATE SET points = points + 1
       RETURNING points`,
    )
      .bind(c.guildId, user.id)
      .first<{ points: number }>()
    return `${user.displayName} has ${row!.points} points.`
  },
})
```

Always pass values through `bind`, never into the SQL string.

## Cooldowns

A cooldown has to be checked and started in one step, or someone who sends a Command five times at once gets past it five times. One statement does both: it changes the row only when the last cooldown is over, and returns it only if it did.

```sql
CREATE TABLE cooldowns (key TEXT PRIMARY KEY, ends INTEGER NOT NULL);
```

```ts twoslash
interface D1PreparedStatement { bind(...values: unknown[]): D1PreparedStatement; first<T>(): Promise<T | null> }
interface D1Database { prepare(sql: string): D1PreparedStatement }
// ---cut---
// src/cooldown.ts
import { timestamp, UserError } from "composurejs"

/** Starts a cooldown of `ms`, or tells the user when the current one ends. */
export async function cooldown(db: D1Database, key: string, ms: number): Promise<void> {
  const now = Date.now()
  const started = await db
    .prepare(
      `INSERT INTO cooldowns (key, ends) VALUES (?1, ?2)
       ON CONFLICT (key) DO UPDATE SET ends = excluded.ends WHERE ends <= ?3
       RETURNING ends`,
    )
    .bind(key, now + ms, now)
    .first()
  if (started) return
  const current = await db.prepare("SELECT ends FROM cooldowns WHERE key = ?1").bind(key).first<{ ends: number }>()
  throw new UserError(`You can do that again ${timestamp(current?.ends ?? now + ms, "R")}.`)
}
```

```tsx twoslash
// @filename: env.d.ts
interface D1Database { prepare(sql: string): unknown }
interface Env { DB: D1Database }
// @filename: register.ts
import "composurejs"
declare module "composurejs" {
  interface Register {
    Env: { Bindings: Env }
  }
}
// @filename: cooldown.ts
export declare function cooldown(db: D1Database, key: string, ms: number): Promise<void>
// @filename: daily.tsx
// ---cut---
import { command } from "composurejs"
import { cooldown } from "./cooldown.ts"

export const daily = command({
  name: "daily",
  description: "Your daily reward",
  handler: async (c) => {
    await cooldown(c.env.DB, `daily:${c.user.id}`, 24 * 60 * 60 * 1000)
    return "Here are your 100 coins. See you tomorrow!"
  },
})
```

The key decides who shares it: a user as here, a channel (`c.channelId`) or a server (`c.guildId`). Discord shows `timestamp(.., "R")` as "in 3 hours", counting down.

Call it in the handler, after checking the input, so a mistake doesn't start the cooldown. In [Middleware](./middleware) it would also run for every button the Command sends and for each letter typed into an autocomplete.

On one Node or Bun process that you don't mind resetting, a `Map` of keys to end times does the same.

## Doing something once

Two clicks can arrive together, and Discord sends a [Webhook Event](./events) again when it got no answer. When the work is a write to your database, let the database refuse the second one:

```ts twoslash
interface D1PreparedStatement { bind(...values: unknown[]): D1PreparedStatement; first<T>(): Promise<T | null>; run(): Promise<{ meta: { changes: number } }> }
interface D1Database { prepare(sql: string): D1PreparedStatement }
// ---cut---
/** Records a purchase. Returns false for one already recorded. */
export async function addPurchase(db: D1Database, entitlement: { id: string; user_id?: string }, coins: number): Promise<boolean> {
  const { meta } = await db
    .prepare("INSERT INTO purchases (id, user, coins) VALUES (?1, ?2, ?3) ON CONFLICT (id) DO NOTHING")
    .bind(entitlement.id, entitlement.user_id ?? null, coins)
    .run()
  return meta.changes === 1
}
```

A user's coins are then the sum of their purchases, and there is no second number to get out of step. For something with a state, put the old state in the condition: `UPDATE payouts SET status = 'paid' WHERE id = ?1 AND status = 'open'` changes a row for one click only.

When the work is outside the database, such as a message or a role, claim it first in the same way, then do it. If it fails in between it stays undone, so log it. For one Interaction, `c.interaction.id` is a key nothing else has.
