---
title: "Fix \"This interaction failed\" and other errors"
description: "Why Discord says \"This interaction failed\", why commands don't show up or an endpoint won't save, and how to fix build, token and tunnel errors."
---

# Troubleshooting

Start with `composure doctor`, or `composure doctor --mode development` for your Dev Application: it checks the env files, the key, the token, the servers, the endpoint and the App, and [says what to fix](./deploying#composure-doctor).

## In Discord

### "This interaction failed"

Your bot answered with something Discord rejected, didn't answer within 3 seconds, or wasn't reached at all. Check the log: render errors (limits, placement) and handler errors are logged with what went wrong, tagged with the Interaction ([Logging](./logging)). For slow work, [defer](./deferring).

### The Interactions Endpoint URL won't save

`composure endpoint` and the Developer Portal refuse it for the same reasons. Discord sends a signed PING to a new URL first. The server must be running and reachable, and `DISCORD_PUBLIC_KEY` must be the public key of that same application. A wrong key gets 401. A missing or malformed one gets 500; on Node and Bun the server also logs it at startup (`No usable Credentials`).

### Commands don't show up

Run `composure sync` (or set [`dev.guild`](./local-dev#options) while developing). Global Commands can take a while to appear in clients; guild Commands appear at once. Check `contexts` and `integrationTypes` if a Command is missing in DMs or in user installs.

### "This message is outdated."

The button's handler id no longer exists, or its values no longer decode. Usually the handler moved, was renamed, or now captures something different. Use [`named()`](./views#ids-deploys-and-named) for messages meant to last.

### `Buttons already sent would run another handler`

Handlers were added, removed or reordered in a component, so a generated id now belongs to another one. Write the handler it belonged to as `named("_..", ..)`, as the message says ([The Handler Lock](./deploying#the-handler-lock)).

## Errors from your code

### `<Button onClick> got a function the build did not compile`

Either the build didn't run the plugin (add `composure()` to `plugins` in `vite.config.ts`, and to `vitest.config.ts` for tests), or the function reached the prop some way the plugin cannot follow, such as stored in an object or returned from a component. Write handlers inline, as a local `const` or `function`, at module scope or with `named()`, and pass handler props on unchanged ([Where a handler can come from](./views#where-a-handler-can-come-from)).

### `go is a local variable that does not hold a function written there`

Also `go is declared with let` and `a handler made by a call cannot be hoisted`.

Write the function inline on the prop, or declare it with `const go = (c) => ..` or `function go(c) {..}`.

### `The onClick handler reads go, a function declared inside a function`

A hoisted handler cannot reach a function declared in the component around it. Declare it inside the handler, or at module scope.

### `The onClick handler reads this of the function around it`

A hoisted handler has no `this`, `super` or `arguments` of the method it was written in. Read the value into a `const` before the JSX (`const { price } = this`) and use that.

### `The onClick handler reads .., which the module neither declares nor imports`

Import it. If it is a global your project adds itself, read it as `globalThis.name`, or declare it in the module with `declare const`.

### ``The handler in .. captures `user`, which is an object``

Handlers carry their values in the button's `custom_id`. Capture `user.id` and load the rest inside the handler.

### `custom_id is 112 characters; the limit is 100`

The captured values are too long. Capture an id and load the data in an async component or the handler.

### `<Local> is defined inside a function, but the onClick handler rendering it is hoisted to module scope`

Move the component to module scope.

### `'File' cannot be used as a JSX component`

Also `Text` and `Option`.

The tag is missing from your imports, so TypeScript found the DOM global of the same name. Import it from `composurejs`.

### `c.bot needs a bot token`

Set `DISCORD_TOKEN`, or pass `credentials: { publicKey, token }` to the App.

### `RateLimitedError`

Short waits are handled. `RateLimitedError` means the rate limit ends more than 2 seconds from now: slow down, or do the work deferred or in the background and raise `maxRateLimitWait` on the App.

## The build

### `composure() only compiles the App; the plugin next to it serves and builds it.`

`plugins` has only `composure()`. Add `server()` from `@composurejs/vite` for Node and Bun, or `cloudflare()` from `@cloudflare/vite-plugin` for Workers. `vite dev` warns with the same words.

### `src/app.tsx must export the App as app or as its default export`

`server()` serves that module's App, and [Sync](./deploying#sync) reads its Commands there. Export it, or name the module that does with `composure({ app: "src/bot.ts" })`. `src/app.tsx does not exist` has the same fix.

## The Dev Loop

`vite dev` logs one `[composure]` line per stage ([Local development](./local-dev#what-vite-dev-does)). A stage that fails logs `<stage> failed: ...` with what it last saw, and the server keeps running: fix the cause and restart `vite dev`.

### `Set the Interactions Endpoint URL by hand: ...`

Nothing was repointed, and the line says why: `DISCORD_TOKEN is not set` (add it to `.env.local`), `dev.application is not set` (add your Dev Application's id to the config, or paste the URL into the Developer Portal), or `dev.application (...) is not the token's application (...)` (the token in `.env.local` belongs to another application, maybe production's: use the Dev Application's token, or fix the id).

### `cloudflared failed: ...`

No cloudflared could be found or downloaded. `no release is pinned for <platform>`: install cloudflared, or set `CLOUDFLARED_PATH` to it. `downloading cloudflared from ... failed`: GitHub could not be reached; retry, or install it. `does not match its pinned SHA-256`: the download was not the pinned release, and was not kept; install cloudflared yourself and report it. (When the line ends in `replacing it`, the cached copy had changed since, and is downloaded again.)

### `tunnel failed: no registered connection from cloudflared within 30s (last: ...)`

The quick tunnel didn't connect. `last` is cloudflared's last log line: usually a network that blocks outbound connections to Cloudflare (port 7844), or trycloudflare.com refusing new tunnels for a while (`429 Too Many Requests`); wait a minute and restart. `cloudflared exited (...) before connecting` shows why it stopped. `cloudflared is not installed` means `CLOUDFLARED_PATH` names a missing file.

### `tunnel failed: no connection within 30s`

A named tunnel, or your own tunnel function, didn't connect in 30 seconds. For a named tunnel, check that it exists and is not already run elsewhere with another configuration. `cloudflared tunnel token <name> failed (...)`: run `cloudflared tunnel login` once, or set `CLOUDFLARE_TUNNEL_TOKEN`.

### `tunnel <name> has no route for <host>`, `routes <host> to ..., but vite dev listens on http://localhost:<port>`

A warning: the named tunnel's public hostnames in the Cloudflare dashboard don't send `hostname` to Vite. Change the route (Networks → Tunnels), or Vite's `server.port`.

### `dns failed: no A record for <host> from trycloudflare.com's nameservers within 60s (last: ...)`

The quick tunnel connected, but its hostname was never published, or the nameservers could not be asked (`last` shows the DNS error, e.g. a network that blocks DNS to anything but its own resolver). Restart to get a new hostname, or use a [named tunnel](./local-dev#named-tunnel).

### `probe failed: no 401 from <url>/interactions within 30s (last: ...)`

The tunnel is up, but the App didn't answer through it. `HTTP 403`: Vite's host check blocked the tunnel's host; with a tunnel function, add its host to `server.allowedHosts`. `HTTP 404`: nothing serves the App (`vite dev` also says so at start when `composure()` is the only plugin): add `server()` (Node, Bun) or `cloudflare()` (Workers) next to `composure()`. `HTTP 500`: the App failed to load or has no `DISCORD_PUBLIC_KEY` (check `.env.local`, and the terminal for the error). `HTTP 530`: Cloudflare cannot route the hostname to a running tunnel. `ECONNREFUSED`, `ETIMEDOUT`: the tunnel's address can't be reached from here.

### `refused a POST through the tunnel: only /interactions and /events are served there.`

Logged once. If it was Discord's, its URL has another path: set `dev.eventsPath` to the App's `eventsPath`, and end the Interactions Endpoint URL with `/interactions`. Otherwise it was a stranger's, and there is nothing to do ([What the tunnel exposes](./local-dev#what-the-tunnel-exposes)).

### `Not Found: outside this machine, vite dev answers only Discord's endpoints.`

You opened `vite dev` at an address other than `localhost`, such as your machine's on the local network, or through a proxy. Open it on `localhost`, or set `dev.tunnel: false` while you need that.

### `rate limited; retrying in <n>s`

Discord's rate limit on editing the application, usually after several restarts in a row. The plugin waits it out; nothing to do.

### `credentials failed: DISCORD_PUBLIC_KEY (..) is not the public key of application <id>, whose token is DISCORD_TOKEN (..)`

The two are from different applications, so the App would reject everything Discord sends, and no tunnel was opened. The message names where each is set and the key that goes with the token. Put the Dev Application's in `.env.local`, and remove a variable your shell sets, which wins over it.

### `credentials failed: Discord rejected DISCORD_TOKEN (..)`

Reset the bot token in the Developer Portal and update it where the message says it is set. `credentials failed: reading the token's application: ...` means Discord could not be asked.

### `DISCORD_PUBLIC_KEY is not set: using application <id>'s, read with DISCORD_TOKEN`

Nothing to fix. `vite dev` found the key with the token. Add it to `.env.local` to skip that, or to run the tests of a bot that reads it.

### `DISCORD_PUBLIC_KEY is not set. Unless the App gets its Credentials elsewhere, add this line to .env.local`

The same for a Worker, which `vite dev` cannot give a variable: paste the line. Ignore it if your App has its own `credentials` loader, or `vars` in `wrangler.jsonc` sets the key.

### `The Worker reads .dev.vars and, because that file exists, not .env.local`

Wrangler reads one or the other. Move the variables to `.env.local` and delete `.dev.vars`.

### `DISCORD_PUBLIC_KEY is set only in the environment, which the Worker does not see in vite dev`

Put it in `.env.local`.

### `Discord could not verify <url>; retrying once in 65s`

If the retry fails too: `repoint failed: ... The endpoint must answer Discord's signed PING`.

The key matches, but Discord could not reach the App or its PING got no valid answer. Check that requests through the tunnel reach this server: open the URL in a browser. `Not Found: outside this machine, vite dev answers only Discord's endpoints.` means the tunnel reaches `vite dev`; a Cloudflare error page or no answer means it doesn't. Then check that nothing in front of the App changes the request.

### `.env sets DISCORD_TOKEN, and Vite loads .env in every mode`

A warning: a token in `.env` (often production's, from before `.env.production.local`) reaches `vite dev` unless `.env.local` sets its own. Move it to `.env.production.local` and keep the Dev Application's in `.env.local`.

### `DISCORD_TOKEN comes from .env.local, the Dev Application's`

A warning from `composure sync`: in production mode, neither the environment nor `.env.production.local` sets `DISCORD_TOKEN`, so the sync goes to the Dev Application. Put production's token in `.env.production.local`, or pass `--mode development` if the Dev Application is what you meant.

### `The Vite config could not be loaded, so its resolve, define and composure({ app }) are not used`

A warning from `composure sync`, which reads those from your Vite config; the message ends with what the config threw. Sync goes on without them, which is fine unless your App uses an alias, a `define` or its own `app` path.

### `dev.application (..) is not the token's application (..); not syncing its Commands.`

`DISCORD_TOKEN` in `.env.local` belongs to another application than `dev.application`, often production. Use the Dev Application's token, then restart `vite dev`.

### `The bot is not in server <id>, or may not add Commands there (Discord: Missing Access)`

From dev Sync and `composure sync`. Open the link in the message to add the bot, with its Commands, to that server. If the id is wrong, fix `dev.guild` or the scope's `COMPOSURE_SCOPE_<NAME>`.

### `dev Sync needs DISCORD_TOKEN (in .env.local).`, `dev Sync failed: ...`

dev Sync couldn't run, or Discord rejected a Command definition; the message says which. The server keeps running, and the next save tries again.

## Something else?

Ask in the [Discord server](https://discord.com/invite/8rWjWtp3pG), or open an issue on [GitHub](https://github.com/BlueFrog130/composure-js/issues).
