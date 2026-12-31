# Gateway events reach Listeners through a Session that a Host keeps open

**Status: draft.** Nothing here is built. The Open section lists what must be settled before this is accepted. It would amend [ADR 0013](./0013-webhook-events.md) (one handler per tree stays the rule for Webhook Events only) and [ADR 0026](./0026-owning-route.md) (Listeners get an Owning Route key).

A bot can only answer: nothing tells it that a member joined or that someone mentioned it, because those events exist only on Discord's gateway, a WebSocket the bot must open and keep open. An App may now also list Listeners for them. This is opt-in: a bot without Listeners opens no connection and stays a function from `Request` to `Response`.

**Interactions stay on HTTP.** Discord delivers Interactions either to the Interactions Endpoint URL or over the gateway, never both, so with the URL set the connection carries only the other events. `app.fetch`, signatures, Auto Defer and the callback path do not change. A Listener sends a View with `c.bot`, and its clicks arrive over HTTP with their Captures in the `custom_id`, so the connection and whatever answers the click share no state. An `INTERACTION_CREATE` on the gateway means the URL is unset: it is logged as a warning naming the setting.

**Listener.** `listener({ name, event, intents, run })` defines one, `app.listen(welcome)` lists it, and `createFactory<BotEnv>().listener` types it, as for Commands (ADR 0001). A tree may list any number, several for one event included. Every Listener for an event runs, concurrently, as Background Work; one that throws is logged and affects no other. Events are started in the order Discord sends them but not awaited in turn. `run(c, data)` gets what an Event Handler's `c` has (`env`, `data`, `bot`, `log`, `waitUntil`) and the payload as Discord sent it, typed from `discord-api-types`. There is no cache. `intents` is explicit, because an event can belong to several (`MESSAGE_CREATE` in servers or in DMs) and privileged ones must also be turned on in the Developer Portal; `app.check()` rejects a Listener whose intents do not cover its event, and two Listeners with one name. An event nobody listens to, or that this version does not know, is skipped.

**Middleware.** It does not run around a Listener, since it wraps an Interaction and its Output. It does run for a click on what a Listener sent: `name` gives the Listener an Owning Route key, so its buttons run the middleware of the Apps that list it. Without the key they would run only the root App's, which is the trap ADR 0026 removed for Commands. The cost is the same 6 characters, and renaming a Listener outdates its buttons.

**Session.** `composurejs/gateway` holds the protocol: Identify with the union of the tree's intents, heartbeats, Resume, reconnects, close codes. It uses only the Web `WebSocket` and timers, so it meets core's no-Node rule, and it takes a store for the session id, resume URL and sequence number. It is a subpath so that a bot without Listeners does not bundle it (ADR 0019). It can send as well as receive, which presence needs and voice would. The bot token, session id and message content are never logged.

**Host.** What keeps a Session open is the only part that differs by platform.

- *Node and Bun:* the Default Server opens it when the App lists Listeners; `serve(app, { gateway: false })` does not. Its store is memory, so events during a restart are missed. One process may hold a shard: a second replica, or a rolling deploy that overlaps, runs every Listener twice. In `vite dev`, `server()` keeps one connection and imports the App again for each event, as it does for each request, so an edit does not spend one of Discord's limited daily Identifies.
- *Workers:* one Durable Object per shard, from `@composurejs/vite/cloudflare`, next to the Default Server as ADR 0024 allows for a platform that needs real glue. `gatewayObject(app)` makes the class to export, and `withGateway(app, "GATEWAY")` the Worker's `fetch` and `scheduled`; `ensureGateway(env.GATEWAY)` is exported for a Worker with a `scheduled` of its own. Listeners run inside the object. A plain Worker can open a WebSocket, but only for as long as one invocation lasts.
- *Elsewhere* (Vercel, Lambda): none. The same App runs in a small Node process for its Listeners, while Interactions stay where they are.

An App with Listeners behind an entry with no Host warns once.

**Staying up on Workers.** An outbound WebSocket never hibernates, and it prevents eviction for only 15 minutes; after that an object with no incoming requests or events is evicted within 70 to 140 seconds. An alarm every 30 seconds is such an event. It also reopens a socket that is gone, which covers deploys and runtime restarts, both of which drop the connection. A deploy does not start an object that never ran, so the cron trigger does, and so does the first request in each isolate, which covers `vite dev`. The store is the object's SQLite storage. The sequence number is saved at most once a second: a write per event would be the largest cost on a busy bot. So a crash may repeat about a second of events, and may lose those whose Listeners were still running.

**Cost.** An always-on object is billed for 128 MB: 331,776 GB-s in 30 days, inside the 400,000 the Workers Paid plan includes and $4.15 when that is used up. Alarms and the cron add about $0.12 and the sequence at most $2.59, with no allowance left. On the Free plan it uses 11,059 of the 13,000 GB-s allowed a day, shared by the whole account; past the limit the gateway stops until 00:00 UTC, while Commands and clicks, which run in the Worker, keep working. (Cloudflare's rates, December 2026.)

**Testing.** `dispatch(app, "GUILD_MEMBER_ADD", data)` in `composurejs/testing` runs the matching Listeners and returns their REST requests, as `sendEvent` does. The Session is tested against a scripted fake gateway, and the Durable Object in Miniflare against the same one. So far a throwaway spike on local workerd showed a plain class holding an outbound socket after its request ended, and, once the object was aborted, its alarm alone reconnecting with Resume. It ran for seconds and never met Discord or a real eviction.

## Open

1. **A day on Cloudflare.** Before anything else is built, a bare Session in a Durable Object runs for a day on the dev bot, to show that the alarm prevents eviction and that Resume works across a deploy. If it fails, the Workers Host needs another design.
2. **Repeats.** About a second of repeated events after a crash is proposed. Saving before every event would never repeat one, at $1 per million handled events.
3. **Connecting by default on Node.** Proposed because it needs no setup; the cost is that anyone running replicas must turn it off on all but one.

## Later

Sharding (Discord requires it from 2,500 servers), presence changed at runtime, and Interactions over the gateway, which would allow `vite dev` without a tunnel. Voice audio is out of scope: it needs UDP, which Workers have not released, and end-to-end encryption. On Node it could be an optional package that connects the Session to an existing voice library.

## Rejected

- One `app.gateway((c, event) => ..)` over a union, as for Webhook Events: there are dozens of events, one `switch` would span unrelated modules, and intents could not be checked against what is handled.
- Inferring intents from events: ambiguous for messages, and it would hide that a bot needs a privileged one.
- Moving Interactions to the gateway where there is one: two ways to answer, and the serverless platforms would lose them.
- Forwarding events from the Durable Object to the Worker, or from a relay to `app.fetch` over signed HTTP: an extra hop and a second secret, when the same App can run its Listeners where the socket is.
- Hibernation behind an external relay that connects in to the object: the relay is an always-on server, which could run the Listeners itself.
- Cloudflare Containers for the gateway: each one comes with a Durable Object anyway, so it only adds cost.
- A guild cache: memory and events most bots do not need. A bot that does is better served by discord.js.
