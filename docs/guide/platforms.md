---
title: "Discord bots on Cloudflare Workers, Node and Bun"
description: "Run the same Discord bot on Cloudflare Workers, Node, Bun or your own fetch server, and load its credentials on each."
---

# Platforms

An App answers `fetch(request, env, platform)`, so it runs on anything that can call a Web fetch handler. Your App's code is the same on each platform.

## Cloudflare Workers

```ts twoslash
// @filename: app.ts
import { App } from "composurejs"
export const app = new App()
// @filename: worker.ts
// ---cut---
import { app } from "./app.ts"

export default app // Workers calls fetch(request, env, ctx): it fits as is
```

Secrets and bindings are `c.env`. Background Work uses `ctx.waitUntil`. Build with `@cloudflare/vite-plugin` ([Deploying](./deploying)).

## Node and Bun

`server()` next to `composure()` builds the **Default Server** around your App (`src/app.tsx`, exported as `app`, or `composure({ app })`): no entry file to write.

```ts twoslash
import composure, { server } from "@composurejs/vite"
import { defineConfig } from "vite"
// ---cut---
export default defineConfig({
  plugins: [composure(), server()], // vite build → dist/index.js: node (or bun) dist/index.js
})
```

It listens on `PORT` (or 3000), passes `process.env` as the env, answers `GET /health` and caps bodies at 1 MiB. It runs on Node and on Bun. `DISCORD_PUBLIC_KEY` is checked at startup: when it is missing or malformed, the server logs it and answers Interactions with 500 until the key loads.

On SIGTERM it stops accepting connections, then waits up to 30 seconds for the requests being answered and for Background Work, and closes what is left. Your platform must allow that long: [Docker](./docker) kills a container 10 seconds after asking it to stop unless you raise `--stop-timeout` (`stop_grace_period` in Compose), and Kubernetes after 30. Raise that limit, or lower `shutdownGrace` below it in an entry of your own.

The Default Server ships in `@composurejs/vite/server`, not in core: core uses no Node APIs, so it runs unchanged on Workers, and the server is built into your bundle by `server()` either way, so it adds no runtime dependency.

## Your own server

To change any of that, write the entry yourself and point `server({ entry })` at it. `@composurejs/vite/server` exports the pieces of the Default Server: `serve` with options, and `toRequest`/`send` to mount the App in a `node:http` server you already have.

```ts twoslash
// @filename: app.ts
import { App } from "composurejs"
export const app = new App()
// @filename: server.ts
// ---cut---
import { serve } from "@composurejs/vite/server"
import { app } from "./app.ts"

const server = await serve(app, { port: 8080, healthPath: "/healthz", shutdownGrace: 10_000 })
console.info({ msg: "Listening", url: server.url })
```

```ts twoslash
import composure, { server } from "@composurejs/vite"
import { defineConfig } from "vite"
// ---cut---
export default defineConfig({
  plugins: [composure(), server({ entry: "src/server.ts" })],
})
```

Behind a load balancer or reverse proxy that keeps connections open, set `keepAliveTimeout` above the proxy's own idle timeout (`serve(app, { keepAliveTimeout: 65_000 })` for one of 60 seconds). Node closes an idle connection after 5 seconds, and a proxy that sends a request down one just being closed answers Discord with a 502.

The entry can skip `@composurejs/vite/server` entirely and call `app.fetch` from anything that speaks Web `Request`/`Response`: `Bun.serve`, Hono, or [Deno and serverless hosts](./serverless). Pass the env, and a platform with `waitUntil` if the host keeps running after the response; without one, Background Work finishes before the response is sent ([Deferring](./deferring)).

```ts twoslash
// @filename: app.ts
import { App } from "composurejs"
export const app = new App()
// @filename: bun.ts
declare const Bun: { serve(options: { port: number; fetch(request: Request): Promise<Response> }): unknown }
// ---cut---
import { createTracker } from "composurejs"
import { app } from "./app.ts"

const platform = createTracker() // waitUntil; platform.settle() on shutdown
Bun.serve({ port: 3000, fetch: (request) => app.fetch(request, process.env, platform) })
```

In `vite dev`, `server()` serves the App itself, so a custom entry applies to the build only. Drop `server()` altogether to build with another plugin.

## Credentials and Bot Data

Core needs only the public key, which by default it reads as `DISCORD_PUBLIC_KEY` from the env (`env` on Workers, `process.env` elsewhere). `DISCORD_TOKEN` enables `c.bot`. To load them elsewhere, or to build your own configuration once:

```tsx twoslash
import { App } from "composurejs"
declare const secrets: { get(name: string): Promise<string> }
// ---cut---
type BotEnv = { Bindings: { CONFIG_URL: string }; Data: { greeting: string } }

export const app = new App<BotEnv>({
  credentials: async (env) => ({ publicKey: await secrets.get("discord-public-key"), token: await secrets.get("discord-token") }),
  data: async (env) => (await fetch(env.CONFIG_URL)).json() as Promise<{ greeting: string }>,
})
```

Loaders run once per isolate (on Workers, at the first request that needs them) and are cached:

- `credentials` runs before the signature can be checked, so nothing covers a slow one: keep it well under Discord's 3 seconds. When it fails, the request is answered 500.
- `data` runs once an Interaction is verified. [Auto Defer](./deferring#auto-defer) covers it along with the handler: the user sees the loading state, then the answer. When it fails, the user sees "Something went wrong." (your Error Renderer does not run, since it may need the data). A [Webhook Event](./events) is answered 500, so Discord sends it again.

Either way the failure is logged, and the next request runs the loader again. So does a loader that takes longer than `loadTimeout` (10 seconds unless you set it).
