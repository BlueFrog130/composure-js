---
title: "Scheduled messages in a Discord bot"
description: "Run a Discord bot's code on a schedule: cron triggers on Cloudflare Workers, timers on Node and Bun, and reminders that are sent once."
---

# Scheduled work

`app.run(env, platform, fn)` runs a function outside any request, for a cron trigger or a timer. Its `c` has the App's `env`, `data`, `log`, `bot` and `waitUntil`, like an [Event Handler's](./events). There is no Interaction, so nobody to answer: send messages through [`c.bot`](./rest), which needs `DISCORD_TOKEN`.

```tsx twoslash
// @filename: app.ts
import { App } from "composurejs"
export const app = new App()
// @filename: morning.tsx
// ---cut---
// src/morning.tsx
import { type EventContext, Text } from "composurejs"
import { createMessage } from "composurejs/rest"

const CHANNEL = "123456789012345678"

export async function goodMorning(c: EventContext): Promise<void> {
  await createMessage(c.bot, CHANNEL, <Text>Good morning! Today is {new Date().toDateString()}.</Text>)
}
```

A failure is logged, and `app.run` rejects with it.

## On Workers

Add the times to `wrangler.jsonc`, in UTC:

```json
"triggers": { "crons": ["0 7 * * *"] }
```

and a `scheduled` handler next to `fetch`:

```ts twoslash
// @filename: app.ts
import { App } from "composurejs"
export const app = new App()
// @filename: morning.ts
import type { EventContext } from "composurejs"
export declare function goodMorning(c: EventContext): Promise<void>
// @filename: worker.ts
import type { Platform } from "composurejs"
interface ExportedHandler<E> { fetch(request: Request, env: E, ctx: Platform): Promise<Response>; scheduled(controller: { cron: string }, env: E, ctx: Platform): Promise<void> }
interface Env { [name: string]: unknown }
// ---cut---
// src/worker.ts
import { app } from "./app.ts"
import { goodMorning } from "./morning.ts"

export default {
  fetch: app.fetch,
  scheduled: (controller, env, ctx) => app.run(env, ctx, goodMorning),
} satisfies ExportedHandler<Env>
```

With several crons, `controller.cron` says which one it is. To try it, run `vite dev` and open `http://localhost:5173/cdn-cgi/local/scheduled`.

## On Node and Bun

Start the timer in a [server entry of your own](./platforms#your-own-server):

```ts twoslash
// @filename: app.ts
import { App } from "composurejs"
export const app = new App()
// @filename: morning.ts
import type { EventContext } from "composurejs"
export declare function goodMorning(c: EventContext): Promise<void>
// @filename: server.ts
// ---cut---
// src/server.ts
import { serve } from "@composurejs/vite/server"
import { app } from "./app.ts"
import { goodMorning } from "./morning.ts"

const DAY = 24 * 60 * 60 * 1000
const { platform } = await serve(app)
// Already logged, and the next day tries again.
setInterval(() => app.run(process.env, platform, goodMorning).catch(() => {}), DAY)
```

`setInterval` counts from the start of the process, so every deploy moves it; for a time of day, use a cron library. Each process has its own timer: with two processes, the message goes out twice, unless they agree through a database as below.

Shutdown waits only for what it knows of. To have it wait for a run under way, hand the promise over: `platform.waitUntil(app.run(..))`.

## Reminders

Work for a time a user picks goes in a table, and a cron every minute (`* * * * *`) sends what is due. This uses [D1](./storage#d1):

```sql
CREATE TABLE reminders (id TEXT PRIMARY KEY, channel TEXT NOT NULL, user TEXT NOT NULL, what TEXT NOT NULL, due INTEGER NOT NULL);
CREATE INDEX reminders_due ON reminders (due);
```

```tsx twoslash
// @filename: env.d.ts
interface D1PreparedStatement { bind(...values: unknown[]): D1PreparedStatement; run(): Promise<unknown>; all<T>(): Promise<{ results: T[] }> }
interface D1Database { prepare(sql: string): D1PreparedStatement }
interface Env { DB: D1Database }
// @filename: bot.ts
import { createFactory } from "composurejs"
export const { app, command } = createFactory<{ Bindings: Env }>()
// @filename: remind.tsx
// ---cut---
// src/remind.tsx
import { type EventContext, option, serializeError } from "composurejs"
import { createMessage } from "composurejs/rest"
import { command } from "./bot.ts"

export const remind = command({
  name: "remind",
  description: "Remind you here later",
  contexts: ["guild"],
  options: {
    minutes: option.integer("In how many minutes", { min: 1, max: 40_320 }),
    what: option.string("Of what", { maxLength: 500 }),
  },
  handler: async (c, { minutes, what }) => {
    const due = Date.now() + minutes * 60_000
    await c.env.DB.prepare("INSERT INTO reminders (id, channel, user, what, due) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(c.interaction.id, c.channelId, c.user.id, what, due)
      .run()
    return c.ephemeral(`I'll remind you <t:${Math.ceil(due / 1000)}:R>.`)
  },
})

/** Sends the reminders that are due; for a cron trigger every minute. */
export async function sendReminders(c: EventContext<{ Bindings: Env }>): Promise<void> {
  const { results } = await c.env.DB.prepare(
    "DELETE FROM reminders WHERE id IN (SELECT id FROM reminders WHERE due <= ?1 ORDER BY due LIMIT 50) RETURNING channel, user, what",
  )
    .bind(Date.now())
    .all<{ channel: string; user: string; what: string }>()
  await Promise.all(
    results.map((r) =>
      createMessage(c.bot, r.channel, `<@${r.user}> ${r.what}`, { allowed_mentions: { users: [r.user] } }).catch((error: unknown) =>
        c.log.warn({ msg: "Reminder not sent", channel: r.channel, error: serializeError(error) }),
      ),
    ),
  )
}
```

The `DELETE .. RETURNING` takes each row for one run only, so a slow run that overlaps the next one sends nothing twice. The price is that a reminder Discord refuses is gone, which the log shows. `allowed_mentions` keeps the text from pinging anyone but its author.

The bot needs to be in the channel's server with permission to write there. A Command can answer without that, but `c.bot` cannot.

## Buttons in scheduled messages

They work like any other, with one difference: no Command sent them, so a click runs only the [root App's Middleware](./security#handlers-sent-outside-a-command). Give them an id with [`named()`](./views#ids-deploys-and-named) if the message should outlast a few deploys.

[Testing](./testing#discord-s-replies-events-and-scheduled-work) shows how to run a scheduled function in a test.
