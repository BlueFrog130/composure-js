# Decisions

One file per decision: what was decided and why, and what was rejected. A later decision that changes one says so, and the changed one names it under its title ("Amended by", "Superseded by"), so an old ADR can be read on its own.

A new ADR takes the number after the highest one, and a line here (`node scripts/check-docs.mjs` fails without it). 0037, 0038, 0039 and 0041 were never used.

## What a bot is written with

- [0001](./0001-explicit-registration.md) Routes are registered explicitly, by chaining on an App that nests
- [0010](./0010-commands-and-options.md) Commands are definition objects whose Options type the handler
- [0040](./0040-entry-point-and-activities.md) An Entry Point is a Command; Sync never drops a stored one
- [0011](./0011-middleware.md) Middleware wraps Routes by return value; an App's middleware covers all its Routes
- [0008](./0008-credentials-and-bot-data.md) Credentials and Bot Data are typed values, loaded once per isolate at the edge
- [0043](./0043-register.md) A bot declares its Env once, in `Register`
- [0013](./0013-webhook-events.md) Webhook Events: one handler of a decoded union, routed by path, never an error
- [0044](./0044-work-outside-a-request.md) Work outside a request runs through the App

## Views and handlers

- [0004](./0004-jsx-runtime.md) A custom JSX runtime builds Discord component JSON; placement is checked at render
- [0015](./0015-inline-handlers-everywhere.md) Inline Handlers anywhere, compiled by the required Vite plugin; no View declarations
- [0026](./0026-owning-route.md) A click runs the middleware of the Command that rendered it (the Owning Route)
- [0036](./0036-custom-handler-props.md) A component's own `on*` props take handlers, and stay functions
- [0028](./0028-forms.md) Forms: a modal's inputs defined once, its values typed and parsed from them
- [0029](./0029-handler-lock.md) The Handler Lock: committed handler ids, checked by the build
- [0035](./0035-handler-fingerprints.md) The Handler Lock fingerprints handlers, and `named()` takes a generated id it lists
- [0023](./0023-static-placement-checks.md) Placement is also checked statically: Vite warnings and a lint rule, from one table in core
- [0032](./0032-placement-follows-function-components.md) The placement check follows function components, across modules
- [0005](./0005-view-inline-handlers.md) Inline Handlers are hoisted by the Vite plugin; without it they throw (superseded by 0015)
- [0009](./0009-custom-id-codec.md) Custom ID State uses a built-in compact Codec; no Standard Schema bridge yet (Codecs superseded by 0015, the format kept)
- [0012](./0012-handlers-and-modal-fields.md) Handlers outside render; modal values typed by a field schema, bound in markup (superseded by 0015)

## Answering and calling Discord

- [0007](./0007-adapters-and-background-work.md) Core owns the pipeline; Adapters only supply env, waitUntil and the entry point
- [0027](./0027-auto-defer.md) Auto Defer: a slow handler is deferred for it, on by default
- [0006](./0006-transport-and-rest.md) REST goes through an injectable Transport; rate limits are tracked per isolate
- [0042](./0042-users-only-mentions.md) Messages ping users only, unless the App or the message says otherwise
- [0003](./0003-wire-types.md) Wire Types come from discord-api-types and the vendored OpenAPI spec
- [0030](./0030-structured-logging.md) Structured logging: bound fields, levels, formats, `c.log`

## Building, running and syncing

- [0025](./0025-no-build-target.md) No build target: the plugins in the config decide the build
- [0024](./0024-default-server.md) A Default Server in the Vite plugin, not adapter packages
- [0031](./0031-dev-loop-rebuilt.md) The Dev Loop rebuilt: typed `dev` options, Tunnels that are ready, and an authoritative-DNS quick tunnel
- [0034](./0034-tunnel-gate.md) The Tunnel Gate: requests through the Tunnel reach only the App's endpoints
- [0016](./0016-sync-cli.md) Sync is a CLI, `composure sync`, that loads the App through Vite
- [0045](./0045-setup-checks.md) Setup is checked early: credentials before the tunnel, `composure doctor`, `composure endpoint`
- [0018](./0018-templates.md) Starter templates come from one generator and are built and tested in CI
- [0014](./0014-vite-build-targets.md) `vite build` per target; Cloudflare composes with @cloudflare/vite-plugin (its `target` superseded by 0025)
- [0017](./0017-dev-loop.md) The Dev Loop is `vite dev`: serve, tunnel, repoint only the dev application, sync to a dev guild (superseded by 0031)
- [0022](./0022-adapter-packages.md) Adapters are their own packages (superseded by 0024)

## This repository

- [0002](./0002-packages-and-names.md) One core package with subpath exports, plus Vite tooling packages
- [0019](./0019-budgets.md) Bundle size is a CI budget; cold start is a benchmark
- [0020](./0020-docs.md) The guide is a VitePress site whose snippets are type-checked
- [0033](./0033-search-and-llms-files.md) Search metadata and llms.txt come from the guide
- [0021](./0021-releases.md) Releases: Changesets, one version, provenance
- [0046](./0046-release-pipeline.md) One pipeline on main: CI, then publish, then deploy; templates checked as they ship
