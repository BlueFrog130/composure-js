// The Worker: `fetch` answers Interactions and Webhook Events (the App, as is), `scheduled` is the
// cron trigger (wrangler.jsonc's `triggers`) announcing new releases.
import type { EventContext } from "composurejs";
import { app } from "./app.tsx";
import type { Bindings, BotEnv } from "./env.ts";
import { announceNew } from "./notify.tsx";

/** Announces new releases. */
export async function announce(c: EventContext<BotEnv>): Promise<void> {
  const versions = await announceNew(c.bot, c.data);
  if (versions.length > 0) c.log.info({ msg: "announced", versions });
}

export default {
  fetch: app.fetch,
  // `app.run` logs a failure; the next run tries again, so this one ends as usual.
  scheduled: (_controller: unknown, env: Bindings, ctx: { waitUntil(promise: Promise<unknown>): void }) => app.run(env, ctx, announce).catch(() => {}),
};
