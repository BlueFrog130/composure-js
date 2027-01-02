---
title: "Reference: options, CLI and environment variables"
description: "Every option of the composurejs App, its Vite plugin and server, every composure command and flag, and every environment variable, with defaults."
---

# Reference

Every setting, with its default. For functions, tags and types, hover them in your editor: their documentation is in the types.

## App options

`new App({ .. })`. All are optional, and only the root App's count.

| Option | Default | |
|---|---|---|
| `credentials` | `DISCORD_PUBLIC_KEY`, `DISCORD_TOKEN` and `DISCORD_APPLICATION_ID` from the env | The public key, bot token and application id, or a [loader](./platforms#credentials-and-bot-data) for them, `(env) => ..`. |
| `data` | `undefined` | Builds [Bot Data](./platforms#credentials-and-bot-data), `c.data`, once per isolate. |
| `loadTimeout` | `10000` ms | How long either loader may take. |
| `autoDefer` | `{ after: 2000 }` | When a slow handler is [deferred for you](./deferring#auto-defer), in ms. `false` turns it off. |
| `allowedMentions` | `{ parse: ["users"] }` | [Who messages may ping](./responses#who-a-message-pings), unless a message says otherwise. |
| `logger` | `info` and above, to the console | [Logger options](#logger-options), or a [logger of your own](./logging#your-own-logger). |
| `eventsPath` | `"/events"` | Where [Webhook Events](./events) arrive. |
| `maxSignatureAge` | `300` s | The oldest request accepted, by its signed timestamp. |
| `maxRateLimitWait` | `2000` ms | How long a [REST](./rest#errors-retries-and-rate-limits) request waits for a rate limit to end before it throws `RateLimitedError`. |
| `requestTimeout` | `10000` ms | How long one attempt at a REST request may take. |
| `transport` | `fetch` | Sends the REST requests. |

### Logger options

`new App({ logger: { .. } })`, or `createLogger({ .. })` outside the App.

| Option | Default | |
|---|---|---|
| `level` | `"info"` | The least severe entries written: `"debug"`, `"info"`, `"warn"`, `"error"`, or `"silent"` for none. |
| `format` | `"object"` on Workers, `"pretty"` elsewhere | How entries are [written](./logging#levels-and-formats): `"object"`, `"pretty"` or `"json"`. |
| `fields` | none | Fields added to every entry. |

## Vite plugin

### `composure()`

The default export of `@composurejs/vite`.

| Option | Default | |
|---|---|---|
| `app` | the first of `src/app.tsx`, `src/app.ts`, .. that exists | The module that exports the App, as `app` or default. Also read by the [CLI](#cli). |
| `dev` | off | The [Dev Loop](#dev) of `vite dev`. |
| `handlerLock` | `true` | Keep and check [`composure.handlers.json`](./deploying#the-handler-lock). |
| `placement` | `true` | Warn about [tags in the wrong place](./components#placement). |
| `include` | JS, TS, JSX and TSX files outside `node_modules` | Which modules are compiled, as a regular expression. |

### `dev`

`composure({ dev: { .. } })`. [Local development](./local-dev#options) explains each.

| Option | Default | |
|---|---|---|
| `application` | none: the URL to set by hand is printed | The Dev Application's id. |
| `guild` | none: no dev Sync | The test server's id. |
| `tunnel` | `"quick"` | Which [Tunnel](./local-dev#tunnels) to open, or `false`. |
| `eventsPath` | `"/events"` | The App's `eventsPath`, if it sets one. |
| `transport` | `fetch` | For tests of the Dev Loop itself. |

### `server()`

Also from `@composurejs/vite`, for [Node and Bun](./platforms#node-and-bun).

| Option | Default | |
|---|---|---|
| `entry` | the Default Server | A [server entry of your own](./platforms#your-own-server) to build instead. |
| `outDir` | `"dist"` | Where the build goes. |

### `serve()`

`serve(app, { .. })` from `@composurejs/vite/server`, for an entry of your own.

| Option | Default | |
|---|---|---|
| `port` | `PORT`, else `3000` | `0` picks a free one. |
| `hostname` | every interface | The address to listen on. |
| `env` | `process.env` | What the App gets as `c.env`. |
| `healthPath` | `"/health"` | Answers `GET` with 200. `false` turns it off. |
| `handleSignals` | `true` | Close gracefully on SIGTERM and SIGINT. |
| `shutdownGrace` | `30000` ms | How long closing waits for requests and Background Work. |
| `keepAliveTimeout` | the runtime's (5 s) | How long an idle connection stays open, in ms. |

## CLI

`composure` comes with `@composurejs/cli`, which every new bot has. Run it with `pnpm exec composure`.

| Command | |
|---|---|
| `composure sync` | Makes Discord's Commands [match the App's](./deploying#sync). |
| `composure doctor` | [Checks the setup](./deploying#composure-doctor) and changes nothing. |
| `composure endpoint <url>` | Sets the application's [Interactions Endpoint URL](./deploying#the-endpoint). |

| Flag | Commands | |
|---|---|---|
| `--mode <mode>` | all | Whose env files and Vite config to read. Default `production`; `development` is the Dev Application. |
| `--root <dir>` | all | The project's folder. Default `.`. |
| `--app <file>` | `sync`, `doctor` | The module that exports the App. Default: the plugin's `app`. |
| `--guild <id>` | `sync`, `doctor` | Sync every Command to this one server, or check only it. |
| `--yes`, `-y` | `sync`, `endpoint` | Don't ask. Required without a terminal. |
| `--dry-run` | `sync` | Only show the plan. |
| `--check` | `sync` | Only show the plan, and exit with 2 when Discord is out of date. |
| `--version`, `-v` | | Print the version. |

Each exits with 1 when it fails or finds a problem.

## Environment variables

[Env files](./local-dev#env-files) says which file each belongs in.

| Variable | Read by | |
|---|---|---|
| `DISCORD_PUBLIC_KEY` | the App, `vite dev`, `doctor` | General Information → Public Key. Required, unless the App has its own `credentials`. |
| `DISCORD_TOKEN` | the App, `vite dev`, the CLI | Bot → Token. |
| `DISCORD_APPLICATION_ID` | the CLI, and the App as a credential | General Information → Application ID. Optional: the CLI reads it from the token. |
| `COMPOSURE_SCOPE_<NAME>` | the CLI | The servers of a Command [scope](./deploying#scopes), separated by commas. |
| `PORT` | the Default Server | Default `3000`. |
| `CI` | `vite build` | Set by CI services. Makes the [Handler Lock](./deploying#the-handler-lock) fail instead of update. `false` or `0` turns that off. |
| `CLOUDFLARE_TUNNEL_TOKEN` | `vite dev` | A [named tunnel's](./local-dev#named-tunnel) token. |
| `CLOUDFLARED_PATH` | `vite dev` | The [cloudflared](./local-dev#cloudflared) to run. |
| `CLOUDFLARE_INCLUDE_PROCESS_ENV` | `vite dev` | Cloudflare's own: `true` lets a Worker in `vite dev` see your shell's variables. |
| `NODE_ENV` | the CLI | Set by the CLI when it isn't: to `development` with `--mode development`, else to `production`. |
| `VITEST` | `vite dev` | Set by Vitest. Keeps the Dev Loop off in tests. |
