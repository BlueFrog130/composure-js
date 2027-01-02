# CLAUDE.md

composurejs: TypeScript framework for HTTP-interaction-only Discord bots on any fetch runtime. Port of the ideas of composure-rs (github.com/BlueFrog130/composure-rs); when unsure of behavior, check what it does and its ADR.

Where things are, and how a request, a build, the Dev Loop and Sync work: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Why: [docs/adr](docs/adr/README.md). Words: [CONTEXT.md](CONTEXT.md).

## Commands

```sh
pnpm install
pnpm test                      # pnpm build, then the Vitest projects: packages/*, examples/*, bots/*
pnpm vitest run -t "signed fixtures"   # one test by name (run pnpm build once first for packages/cli, examples/ and bots/)
pnpm typecheck                 # per package; composurejs also runs tsconfig.core.json (no Node types)
pnpm lint                      # builds @composurejs/eslint-plugin (bots/composure's oxlint JS plugin), then oxlint (.oxlintrc.json)
node scripts/check-docs.mjs    # files named here and in docs/ARCHITECTURE.md exist, every source file and ADR is listed (in CI)
pnpm fmt                       # oxfmt (.oxfmtrc.json); CI runs pnpm fmt:check. Markdown is not formatted
pnpm build                     # tsdown (declarations from tsconfig.build.json: src only)
pnpm -C examples/bot build     # vite build → Worker in dist/ (minified)
pnpm size                      # builds examples/bot, then size-limit (.size-limit.json): CI fails past a limit
pnpm -C examples/bot coldstart # workerd cold start vs. an empty Worker (report only)
pnpm -C docs dev               # the guide; `pnpm -C docs build` type-checks every ```ts twoslash snippet (after pnpm build)
pnpm -C examples/bot dev       # vite dev on workerd; needs DISCORD_PUBLIC_KEY in examples/bot/.env.local
pnpm vitest run --project bot  # composurejs's own bot (bots/composure); its build test needs pnpm build first
```

REST: `packages/composurejs/spec/openapi.json` is Discord's spec at the commit in `PINNED` next to it; `node packages/composurejs/scripts/update-spec.mjs [sha]` refreshes it and regenerates `src/rest/schema.d.ts` and `operations.d.ts` (via TypeScript 5.9 in `pnpm dlx`; openapi-typescript cannot run on TypeScript 7). A new Endpoint's route goes in `src/rest/routes.ts` with the spec's exact path and operationId; `PRINT_UNIMPLEMENTED=1 pnpm vitest run rest-spec` lists the rest.

Releases: Changesets (`pnpm changeset` for any change to composurejs, @composurejs/vite, @composurejs/cli, @composurejs/eslint-plugin, create-composurejs; never bump versions by hand). All five release together at one version (`fixed` in `.changeset/config.json`, ADR 0021); `node scripts/check-versions.mjs` checks it in CI. `.github/workflows/release.yml` runs on every push to main: CI (`ci.yml`), then the Version Packages PR or the publish (trusted publishing, from the `npm` environment), then the bot's deploy (`bot.yml`); ADR 0046. Actions are pinned to commits. Packages ship `dist` and the LICENSE, which `pnpm pack` adds. The settings on GitHub and npm this relies on are in `CONTRIBUTING.md`.

Starter templates: `node scripts/check-templates.mjs [--pm npm|pnpm[@version]|bun] [template..]` (after `pnpm build`) packs the packages, serves them from a local registry, creates a bot per template in a temp directory, and installs, typechecks, tests and builds it (ADR 0046).

cloudflared: `node packages/vite/scripts/bump-cloudflared.mjs [version]` changes the release the Dev Loop downloads, and its checksums.

Use pnpm only. pnpm 12 blocks dependency build scripts unless they're listed in `allowBuilds` in `pnpm-workspace.yaml`.

## Rules

### Everywhere

- Use the words in `CONTEXT.md`. Record a decision as `docs/adr/NNNN-*.md` with a line in `docs/adr/README.md`: one dense paragraph or a few, saying what was decided and why, plus the alternatives that were rejected. An ADR it changes gets an "Amended by" line.
- A new, moved or removed source file changes its line in `docs/ARCHITECTURE.md`.
- Unknown Discord data (interaction types, component types, events) is answered or passed through. It must never throw.
- Logs are structured objects. Never log the interaction token, a URL containing it, or Custom ID State.

### Core (`packages/composurejs/src`)

- No Node APIs or types. `tsconfig.core.json` enforces it.
- Zero runtime dependencies. `discord-api-types` is imported with `import type` only, so its enums are restated in `discord.ts`.
- `rest/schema.d.ts` and `rest/operations.d.ts` are generated: never edit them.
- Change a placement rule in `placement/rules.ts` and `jsx/render.ts` together: `test/placement.test.tsx` renders every pair against the table.
- Add a case to `test/fixtures.tsx` for every new Interaction shape.
- Test what `Register` types in `test/register`, a TypeScript program of its own: a filled-in `Register` applies to a whole program.

### Inline Handlers

- Generated ids are live data, in every button already sent: never change what `generatedId` in `transform.ts` hashes, nor an expectation in `packages/vite/test/ids.test.ts`.
- The `__handler(..)` call that `transform.ts` writes is its contract with core's `handlers.ts`: change both together.
- Vite is required (ADR 0015): there is no un-compiled API. The Vitest configs import the plugin from source, so tests run through it; `packages/composurejs/test/handlers.test.tsx` imports from `../src` by path to get un-compiled code. Core's config turns placement warnings off, since its render tests misplace tags on purpose.
- Plugin instances that load the App for Sync pass `handlerLock: false`.

### Plugins, Dev Loop and server

- `composure()`, `server()` and `@cloudflare/vite-plugin` do not inspect each other, beyond the `api` that `composure()` offers `server()` (ADR 0025).
- The Dev Loop's settings are options of `composure({ dev })`; the environment holds only its secrets (`DISCORD_TOKEN`, `DISCORD_PUBLIC_KEY`, `CLOUDFLARE_TUNNEL_TOKEN`). It never runs under Vitest without `dev.transport`.
- Nothing may look a quick tunnel's host up through a recursive resolver before it has an A record (ADR 0031).
- There are no adapter packages (ADR 0024). `server.ts` uses Node APIs only and must run on Node and Bun.

### Tests

- Tests never reach Discord: `answer` uses a fresh `MockTransport` by default, and `test-bot-token` as the bot token.
- `examples/bot/test/build.test.ts` builds into `.tmp/`, so that `dist/`, which `size` and `coldstart` measure, stays a production build. It runs the Worker in Miniflare, whose version must match wrangler's, and skips Bun when `bun` is not on PATH.

### Bots and templates

- Change a template in `packages/create-composurejs/src/templates.ts`, never by hand in a generated copy.
- `bots/composure` is the counterpart of composure-rs's `bots/composure`, in the same Discord server. Keep its Commands in step with the rs bot's; its README says what keeps the two apart.

### Docs

- The guide is `docs/guide/*.md`, one chapter per topic. Update the chapter when an API changes. Code blocks that show API use ```ts twoslash / ```tsx twoslash, so a type error fails the docs build (`// ---cut---` hides setup, `// @filename:` splits files). docs pins TypeScript 5.9 because twoslash needs the TypeScript 5 compiler API.
- A chapter needs a `title` and `description` in its frontmatter and a sidebar entry: `docs/.vitepress/seo.ts` builds the head tags, `llms.txt` and `llms-full.txt` from them (ADR 0033). `docs/public/og.png` is rendered from `docs/.vitepress/og.html`.
- The home page (`docs/index.md`) and the Discord previews (`docs/.vitepress/theme/components`: `<DiscordMessage>`, `<CounterDemo>`, `<ReviewDemo>`) repeat core's `custom_id` format and Form errors by hand: keep them in step (ADR 0020).
- What the site is for, and how it should look: `docs/PRODUCT.md` and `docs/.impeccable`.

## Agent skills

### Issue tracker

GitHub Issues on BlueFrog130/composure-js, via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` is the glossary, ADRs in `docs/adr/`. See `docs/agents/domain.md`.
