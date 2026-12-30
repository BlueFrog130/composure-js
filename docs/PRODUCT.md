# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Primary: TypeScript web developers who know JSX, Vite and fetch runtimes (Cloudflare Workers, Node, Bun) and may never have built a Discord bot. They arrive to decide whether composurejs is worth trying, then return to the guide while building.
Secondary: developers with an existing Discord bot, and current users looking something up.

## Product Purpose
composurejs is a TypeScript framework for Discord bots that receive HTTP Interactions only. The site has to show what the code looks like and what it produces in Discord, get a reader to `pnpm create composurejs my-bot`, and answer questions while they build.

## Positioning
A button's click handler is a function written on the button. The Vite plugin compiles it, and the values it reads travel in the button's `custom_id`, so nothing is registered or stored between clicks.

## Capabilities and Constraints
- Runs on Cloudflare Workers, Node 22.12+ and Bun. Vite is required.
- HTTP Interactions and Webhook Events only: no gateway, so no reading ordinary messages, no presence, no voice.
- Messages are checked against Discord's limits at render, with errors that name the rule.
- 0.x: the API may change between minor versions.
- Terminology comes from `CONTEXT.md`.
- The site is VitePress. API snippets are `twoslash` blocks compiled against the built packages; a type error fails the docs build. URLs under `/guide/` stay.

## Brand Commitments
- The name `composurejs`, lowercase, and the existing logo (`assets/logo.svg`).
- Copy must not read as AI-written: no slogans, plain statements, code before claims.
- The user named the TanStack docs as a reference they like: it sets the craft bar.

## Evidence on Hand
- Runnable code: `examples/bot`, `bots/composure` (composurejs's own bot, in production).
- About 18 kB minified and brotlied for a Worker with Commands and JSX (README); limits enforced by `.size-limit.json`.
- Absent, never to be invented: testimonials, user counts, customer logos, benchmarks against other libraries.

## Product Principles
1. Show the code, then what Discord shows for it.
2. Say what it cannot do as plainly as what it can.
3. Anything shown as output is output the code produces.
4. The guide answers the question first and explains second.
