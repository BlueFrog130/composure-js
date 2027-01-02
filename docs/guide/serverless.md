---
title: "Discord bots on Deno, Vercel, Netlify and AWS Lambda"
description: "Run a composurejs bot as a serverless function: one Vite build that exports the App, and a short handler for Deno, Vercel, Netlify or AWS Lambda."
---

# Deno and serverless hosts

Cloudflare Workers, Node and Bun are what composurejs is built for and tested on. Anything else that can call a Web fetch handler works too, with a few lines of your own.

These hosts bundle functions with their own tools, which know nothing about `onClick`. So build the App with Vite first, and give them the result:

```ts twoslash
// vite.config.ts
import composure, { server } from "@composurejs/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [composure(), server({ entry: "src/app.tsx" })], // dist/index.js exports app
})
```

`vite build` writes `dist/index.js`, self-contained, with the same exports as `src/app.tsx`. Each handler below imports `app` from it. `vite dev` works as [always](./local-dev).

## Background Work

Most of these hosts freeze or stop a function once it has answered. When you pass a `waitUntil` the host honors, answers go out at once and [deferred](./deferring) work continues after them. **If in doubt, pass none.** The App then sends Discord its answer through the REST API, finishes the deferred work, and returns from `fetch` last, so nothing is cut off.

Two things follow without a `waitUntil`:

- The function runs for as long as the deferred work does, so its time limit must allow for that.
- Nothing waits for a promise you give to `c.waitUntil`. `await` it in the handler instead.

## Deno

```ts
// deno.ts
import { app } from "./dist/index.js"

export default {
  fetch: (request: Request) => app.fetch(request, Deno.env.toObject()),
}
```

```sh
deno serve --allow-env --allow-net --port 3000 deno.ts
```

Run with Deno 2.9. Deno Deploy is untested.

## Vercel

```js
// api/interactions.js
import { waitUntil } from "@vercel/functions"
import { app } from "../dist/index.js"

export default {
  fetch: (request) => app.fetch(request, process.env, { waitUntil }),
}
```

```json
// vercel.json
{ "framework": null, "buildCommand": "pnpm build", "outputDirectory": "public" }
```

Install `@vercel/functions`, and commit an empty `public/.gitkeep`.

::: warning Don't let Vercel use its Vite preset
It would publish `dist/`, the code of your bot, as a website. `"framework": null` and an empty `public/` prevent that.
:::

Interactions arrive at `https://<project>.vercel.app/api/interactions`. For [Webhook Events](./events), add the same file as `api/events.js` and set `new App({ eventsPath: "/api/events" })`.

Checked with `vercel build`, not deployed.

## Netlify

```js
// netlify/functions/discord.js
import { app } from "../../dist/index.js"

export default (request, context) => app.fetch(request, process.env, context) // context has waitUntil

export const config = { path: ["/interactions", "/events"] }
```

```toml
# netlify.toml
[build]
  command = "pnpm build"
  publish = "public"
```

Commit an empty `public/.gitkeep` here too: with `publish = "dist"`, your bot's code would be public.

Checked with Netlify's function bundler, not deployed.

## AWS Lambda

A Lambda with a [function URL](https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html) gets an event instead of a `Request`, so translate both ways:

```js
// lambda.mjs
import { app } from "./dist/index.js"

export async function handler(event) {
  const { domainName, http } = event.requestContext
  const request = new Request(`https://${domainName}${event.rawPath}`, {
    method: http.method,
    headers: event.headers,
    body: event.body && Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8"),
  })
  const response = await app.fetch(request, process.env)
  return { statusCode: response.status, headers: Object.fromEntries(response.headers), body: await response.text() }
}
```

- Upload `lambda.mjs`, `dist/` and `package.json`, with `lambda.handler` as the handler and a Node 22 or later runtime.
- Set the URL's auth type to `NONE`. Discord cannot sign requests for AWS, and composurejs refuses any that Discord didn't sign.
- Raise the timeout from Lambda's default of 3 seconds to what your slowest deferred work needs.
- An HTTP API in API Gateway sends the same event (payload format 2.0).

Run in AWS's Node 22 Lambda image, not deployed.

## Everywhere

Set `DISCORD_PUBLIC_KEY` and `DISCORD_TOKEN` as environment variables of the host, never in a file you upload. Then tell Discord the URL with [`composure endpoint`](./deploying#the-endpoint), which fails if the function doesn't answer, and publish the Commands with [`composure sync`](./deploying#sync).

A cold start counts toward Discord's 3 seconds. Keep what runs when the module loads small.
