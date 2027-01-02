# Architecture

How composurejs works from a request to an answer, how a bot is built, run and synced, and what each source file does. The words are those of [CONTEXT.md](../CONTEXT.md); the reasons are in the [ADRs](./adr/README.md).

To find where something lives, read the flow it belongs to, or search the [file lists](#source-files). `node scripts/check-docs.mjs` (in CI) fails when a file named here does not exist, or a source file is missing from the lists.

## Packages

| Path | What |
|---|---|
| `packages/composurejs` | The framework. Runs in every bot, so it uses no Node APIs and has no dependencies at runtime |
| `packages/vite` | `@composurejs/vite`: compiles Inline Handlers, the Dev Loop, and the Default Server for Node and Bun |
| `packages/cli` | `@composurejs/cli`: `composure sync`, `doctor` and `endpoint` |
| `packages/eslint-plugin` | `@composurejs/eslint-plugin`: the placement rule, for ESLint and oxlint |
| `packages/create-composurejs` | `pnpm create composurejs`: the starter templates |
| `examples/bot` | The example, and the bot that the build, size and cold start checks run |
| `bots/composure` | composurejs's own bot, in production on Workers |
| `docs` | The guide (VitePress), the ADRs, this page |

Inside the workspace, packages import each other's source: the `@composurejs/source` export condition is set in `tsconfig.base.json` and in the Vitest configs, except the CLI's. Published packages are `dist` only. The Vite configs of `examples/bot` and `bots/composure` load the built plugin, as any bot's does.

## From a request to an answer

Everything here is in `packages/composurejs/src`.

1. **HTTP.** `app.fetch(request, env, platform)` in `app.ts` is the only entry. Workers call it directly; on Node and Bun the Default Server does (`packages/vite/src/server.ts`). It passes `handleInteraction` in `pipeline.ts` the App's loaders, each run once per isolate. `app-tree.ts` has flattened the App and the Apps it routes to, and checked the rules that span them.
2. **Verify.** `readSigned` checks the cheapest first: method (405), signature headers (401), body up to 1 MiB (413), the Credentials loader (500 if it fails), the Ed25519 signature and its age (401, `verify.ts`), JSON (400). A request at the events path goes to `handleEvent`, described below. A Ping is answered here.
3. **Prepare.** The Interaction gets a logger bound to its ids (`log.ts`) and an Interaction Client (`rest/interaction.ts`). Bot Data loads, then the Context is made (`context.ts`), which handlers know as `c`.
4. **Dispatch.** `dispatch.ts` finds the Command an Interaction belongs to: the one it names, or for a click or modal submit the one whose answer rendered the handler, its Owning Route, written in the `custom_id` (`codec.ts`). That Command's Middleware runs around the rest (`middleware.ts`).
5. **Handler.** A Command gets its Options resolved (`options.ts`). A click or a submit is looked up by Handler Id in `handlers.ts`, which decodes the values the handler captured and the modal's inputs, and checks a Form's (`forms.ts`). An id no handler wrote goes to `app.onCustomId`; one that no longer exists, or no longer decodes, gets the Fallback, "This message is outdated."
6. **Render.** `response.ts` turns what the handler returned (text, markup, `Ephemeral(..)`, `c.defer(..)`, a raw response) into an Interaction Response. Markup is already a tree of nodes, since `jsx-runtime.ts` calls each component as JSX meets it. `jsx/render.ts` walks the tree once, waiting for async Views, and checks placement and Discord's Limits while it writes the component JSON. Handler references placed in it get the Owning Route here.
7. **Errors.** Whatever threw reaches `error-renderer.ts`: the App's Error Renderer, or the default message. Nothing is left unanswered.
8. **Answer.** `respond` says who the message may ping, and the response goes out as JSON. With files, it goes through Discord's callback endpoint as multipart instead, and the HTTP answer is 202.

**Deferring.** From loading Bot Data to the finished answer, the work races Auto Defer's timer: by default, 2 seconds after the request arrived Discord gets a Deferred Response, and the handler keeps running. `c.defer(work)` and `c.deferUpdate(work)` answer with one at once. Either way `finishDeferred` in `defer.ts` runs as Background Work, through `platform.waitUntil`, and `deliver` is the one place that decides how the answer reaches the user: an edit of the loading reply, an edit of the clicked message, or a follow-up. A private answer never goes where others can see it. Without `waitUntil` the Deferred Response goes through the callback endpoint, the work is awaited, and the HTTP answer is 202.

**Webhook Events.** `handleEvent` in `pipeline.ts` verifies the same way, decodes the event (`events.ts`), answers 204 and runs the Event Handler as Background Work with an `EventContext`. `app.run`, for cron triggers and timers, gives its function the same Context (`runWork`).

**REST.** `c.client` is authorized by the Interaction's token, `c.bot` by the bot's. Both are a `RestClient` (`rest/client.ts`): a request waits for its Turn in its rate limit bucket (`rest/rate-limits.ts`), is sent by the App's Transport (`transport.ts`), and is retried where that is safe. Endpoints are plain functions over it (`rest/endpoints.ts`), and a View given as a message is rendered as a response is (`rest/message.ts`).

## Building a bot

Vite is required: `composure()` in `packages/vite/src/index.ts` compiles the handlers, and there is no API without it.

1. **The App module** is `composure({ app })`, or the first that exists of `src/app` and `src/index`, `.tsx` before `.ts` (`app-module.ts`, which Sync and the CLI use too, so they cannot disagree).
2. **Inline Handlers.** `transform.ts` runs on every module before Oxc compiles it. Each function in `onClick`, `onSelect` or `onSubmit`, and each `named("id", fn)`, moves to module scope: `const __composure_h0 = __handler(id, captures, make, where)`, and its site becomes `__composure_h0.bind([values])`. `scope.ts` knows which names are in scope, `captures.ts` which values the handler reads from the functions around it. A function on any other `on*` prop stays one and is tagged with its reference. `modal-forms.ts` finds the Form an `onSubmit` answers.
3. **Handler ids** are a hash of the module's path, the declarations around the handler, its position among them, the prop and the captures. They are in every button already sent, so what is hashed never changes. At run time, `__handler` in core's `handlers.ts` registers each one when its module loads, and `bind` writes `id~route:values` as the `custom_id`.
4. **The Handler Lock.** At the end of a build `lock.ts` compares the handlers it shipped with the committed `composure.handlers.json`: an id that is gone, captures that changed, or an id that other code took over (`fingerprint.ts`). A local build warns and rewrites the file; with `CI` set the build fails.
5. **Placement.** The same step warns about a tag that cannot go where it is, such as a `<Button>` outside a `<Row>`, with `checkPlacement` from `composurejs/placement`. The ESLint rule runs the same check in the editor. Render remains the authority.
6. **The output.** With `@cloudflare/vite-plugin`, a Worker. With `server()` (`server-plugin.ts`), a bundle for Node and Bun: the Default Server of `server.ts` around the App, or an entry of the bot's own.

## The Dev Loop

`vite dev` serves the App through `server()` or `@cloudflare/vite-plugin`. With `composure({ dev })`, `packages/vite/src/dev.ts` also makes Discord reach it. Each stage logs a line, has its own time limit (`stage.ts`), and a failure names its stage. Nothing here runs under Vitest unless a test passes `dev.transport`.

1. **Secrets** come from Vite's env files and the environment (`env.ts`), everything else from `dev`.
2. **dev Sync** (`dev-sync.ts`) syncs the Commands to `dev.guild` at the start and after each change. It does not wait for the Tunnel.
3. **The Tunnel Gate** (`tunnel-gate.ts`) lets requests from outside the machine reach only the App's endpoints, before any other middleware of the dev server.
4. **Credentials** are checked once the server listens: the token's application is `dev.application`, and `DISCORD_PUBLIC_KEY` is its key (`dev-application.ts`).
5. **The Tunnel** opens (`tunnel.ts` picks the kind): a quick tunnel (`quick-tunnel.ts`), a named one (`named-tunnel.ts`), a URL, or a function. `cloudflared.ts` finds or downloads the binary and `cloudflared-process.ts` runs it.
6. **Repoint** (`repoint.ts`) waits until the App answers through the Tunnel, then sets the Dev Application's interactions endpoint to it.

## Sync

`composure sync` makes Discord's stored Commands match the App's.

1. `packages/cli/src/cli.ts` reads the env files of the mode (`project.ts`) and loads the App through Vite with the handler transform (`load.ts`), reading of the bot's Vite config only what its modules need: `resolve`, `define`, and `composure({ app })`.
2. `app.definitions()` returns each Command's Definition and Scope; `command.ts` builds them, and checked them when the Command was defined.
3. `packages/composurejs/src/sync.ts` groups them by target (global, or a guild), compares each with what Discord has (`plan`), and overwrites the targets that differ, one request each (`apply`). A stored Entry Point the App does not define is kept.

`composure doctor` and `composure endpoint` read the same configuration. dev Sync calls the same `plan` and `apply`.

## Source files

### `packages/composurejs/src`

- `app.ts`: the App, built by chaining; `fetch`, `run`, `definitions`, `check`, and the Credentials and Bot Data loaders, cached per isolate.
- `app-tree.ts`: flattens an App and those it routes to for dispatch, and checks the rules that span them.
- `codec.ts`: `custom_id` fields: escaping, captured values with their type, and Owning Route keys.
- `command.ts`: `command`, `group`, `userCommand`, `messageCommand` and `entryPoint`, their Localizations, and the Definitions they make.
- `components.ts`: the built-in tags. Their props' TSDoc is the tag reference.
- `context.ts`: the Context handlers get as `c`.
- `credentials.ts`: Credentials, and the variables they are read from.
- `defer.ts`: Auto Defer, and delivering an answer after a deferral.
- `discord.ts`: Discord's types, and the numbers of its enums that core needs.
- `dispatch.ts`: the Command or Inline Handler an Interaction addresses, run inside its Middleware; autocomplete.
- `error-renderer.ts`: what the user sees when something fails.
- `errors.ts`: every error class.
- `events.ts`: Webhook Events: their types, decoding, and the `EventContext`.
- `factory.ts`: `createFactory<Env>()`, for code with an Env other than the registered one.
- `forms.ts`: `form` and `field`: a modal's inputs, rendered as Labels, and the submitted values parsed and checked.
- `handlers.ts`: the handler registry the compiled code calls, `named`, and running a handler by its `custom_id`.
- `index.ts`: the public exports of `composurejs`.
- `jsx-runtime.ts`: what JSX compiles to (`jsxImportSource: "composurejs"`).
- `jsx-dev-runtime.ts`: the same in development.
- `log.ts`: the Logger, `createLogger`, and how errors are logged.
- `markdown.ts`: `mention`, `timestamp`, `escapeMarkdown` and `md`.
- `message-parts.ts`: Uploads, emoji and `allowedMentions`, wherever a message is rendered or sent.
- `middleware.ts`: `middleware`, and running a chain of them.
- `options.ts`: the Option builders, their rules, and resolving submitted Options.
- `permissions.ts`: `Permission` flags, and the check behind `c.can`.
- `pipeline.ts`: an HTTP request from verifying to answering; Webhook Events; `app.run`.
- `response.ts`: what a handler may return, as an Interaction Response; who a message may ping.
- `sync.ts`: `composurejs/sync`: plan, compare and apply Commands.
- `tags.ts`: the tags by where they go, and the component type of each.
- `tracker.ts`: Background Work on a long-running server.
- `transport.ts`: the Transport, and multipart bodies.
- `types.ts`: `Env`, `Register`, where a bot declares its own, and `Platform`.
- `verify.ts`: Ed25519 signatures.

### `packages/composurejs/src/jsx`

- `node.ts`: the tree JSX builds.
- `render.ts`: the one walk that validates a View and writes Discord's JSON; `LIMITS`.

### `packages/composurejs/src/placement`

- `index.ts`: the exports of `composurejs/placement`.
- `rules.ts`: which tag may go inside which.
- `check.ts`: `checkPlacement`, which applies the rules to a module's source and follows function components.

### `packages/composurejs/src/rest`

- `index.ts`: the exports of `composurejs/rest`.
- `client.ts`: `RestClient` and `BotClient`: sending, retries, timeouts, and the types of a request.
- `rate-limits.ts`: a request's Turn in its rate limit bucket.
- `endpoints.ts`: the Endpoint functions.
- `routes.ts`: their routes, one constant each, checked against Discord's spec.
- `interaction.ts`: the Interaction Client, `c.client`.
- `message.ts`: a View or text as a REST message body.
- `schema.d.ts`: Discord's types, generated from the spec.
- `operations.d.ts`: each operation's method and path, generated from the spec.

### `packages/composurejs/src/testing`

- `index.ts`: the exports of `composurejs/testing`.
- `answer.ts`: `answer`, `sendEvent` and `runApp`, and the `TestResponse` a test clicks and submits on.
- `builders.ts`: Interactions as Discord sends them.
- `key.ts`: a test key that signs them.
- `logs.ts`: `recordLogs`.
- `messages.ts`: the messages an answer's REST requests leave.
- `transport.ts`: `MockTransport`.

### `packages/vite/src`

- `index.ts`: `composure()`: the transform, placement warnings, the lock, and starting the Dev Loop.
- `app-module.ts`: where the App is, and reading it and its Vite config for Sync.
- `captures.ts`: which values a handler reads from the functions around it.
- `cloudflared.ts`: finding or downloading cloudflared.
- `cloudflared-process.ts`: running it, with no more of the environment than it needs.
- `cloudflared-release.ts`: the release that is downloaded, and its checksums; generated.
- `dev.ts`: the Dev Loop: its options, and its stages in order.
- `dev-application.ts`: reading the Dev Application, and checking the credentials.
- `dev-log.ts`: logging as `[composure]` through Vite.
- `dev-sync.ts`: Sync to the dev guild on every change.
- `env.ts`: where a variable is set, and secrets in the wrong file.
- `errors.ts`: `HandlerTransformError`.
- `fingerprint.ts`: what a handler does, as a hash.
- `lock.ts`: the Handler Lock: reading, comparing, writing and describing it.
- `modal-forms.ts`: the Form each `onSubmit` answers.
- `named-tunnel.ts`: a named Cloudflare Tunnel.
- `quick-tunnel.ts`: a quick tunnel, ready once its DNS is.
- `repoint.ts`: pointing the Dev Application at the Tunnel.
- `scope.ts`: lexical scopes over a syntax tree.
- `server.ts`: the Default Server (`@composurejs/vite/server`) for Node and Bun.
- `server-plugin.ts`: `server()`: builds it, and serves the App in `vite dev`.
- `stage.ts`: time limits and failures of the Dev Loop's stages.
- `transform.ts`: hoisting Inline Handlers, and their ids.
- `tunnel.ts`: the kinds of Tunnel `dev.tunnel` takes.
- `tunnel-gate.ts`: what the Tunnel may reach.

### `packages/cli/src`

- `bin.ts`: the `composure` executable.
- `cli.ts`: its commands, and `composure sync`.
- `doctor.ts`: `composure doctor`.
- `endpoint.ts`: `composure endpoint`.
- `index.ts`: the exports, for deploy scripts.
- `load.ts`: loading the App through Vite.
- `project.ts`: a project's env files and App.
- `ui.ts`: what is shown, in a terminal or recorded by a test.

### `packages/eslint-plugin/src`

- `index.ts`: the `placement` rule and `configs.recommended`.

### `packages/create-composurejs/src`

- `bin.ts`: the executable, with the versions it was released with.
- `create.ts`: the questions, writing the files, installing.
- `index.ts`: the exports.
- `templates.ts`: every file of a new bot, for Workers, Node and Bun.

### `scripts`

- `check-docs.mjs`: checks that this page, `CLAUDE.md` and the ADR index match the files.
- `check-templates.mjs`: creates, tests and builds a bot from each template, from the packed packages.
- `check-versions.mjs`: checks that the packages share one version.

Scripts of one package are next to it: `packages/composurejs/scripts` (Discord's spec and the types from it), `packages/vite/scripts` (the cloudflared release), `examples/bot/scripts` (cold start).

## Tests

Each package's tests are in its `test` folder, named after what they cover. They run against the source, except those of the CLI and of the two bots' builds, which need `pnpm build` first. Some cover more than their package:

- `packages/composurejs/test/fixtures.tsx`: signed Interactions of every shape, replayed over `app.fetch` and over the Default Server.
- `packages/composurejs/test/delivery.test.tsx`: what the user ends up seeing for every kind of answer and every way to deliver it, against a fake Discord (`packages/composurejs/test/fake-discord.ts`).
- `packages/composurejs/test/rest-spec.test.ts`: every route against Discord's spec.
- `packages/vite/test/ids.test.ts`: handler ids that must never change.
- `packages/vite/test/dev.test.ts`: the Dev Loop on a real dev server, with a fake Tunnel and a recording Transport.
- `packages/vite/test/lifetime.test.ts`: the Default Server as a process on Node and Bun, stopped by a signal.
- `examples/bot/test/build.test.ts`: real builds for Workers, Node and Bun, run.
