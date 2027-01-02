---
title: "Deploy a Discord bot from GitHub Actions"
description: "A GitHub Actions workflow for a Discord bot: tests and a button check on every pull request, then deploy to Cloudflare Workers and sync slash commands."
---

# GitHub Actions

This workflow checks every pull request, and deploys `main` to Cloudflare Workers:

```yaml
# .github/workflows/bot.yml
name: Bot

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0
        with:
          persist-credentials: false
      - uses: pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1 # v4.3.0
        with:
          version: 12
      - uses: actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm run typecheck
      - run: pnpm run test
      # Fails when the change would break buttons already sent
      - run: pnpm run build

  deploy:
    needs: check
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    environment: production
    # One deploy at a time, never cancelled halfway
    concurrency:
      group: deploy
      cancel-in-progress: false
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0
        with:
          persist-credentials: false
      - uses: pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1 # v4.3.0
        with:
          version: 12
      - uses: actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm run deploy
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      - run: pnpm exec composure sync --yes
        env:
          DISCORD_TOKEN: ${{ secrets.DISCORD_TOKEN }}
```

composurejs's own bot is deployed by [a workflow like it](https://github.com/BlueFrog130/composure-js/blob/main/.github/workflows/bot.yml). The actions are pinned to commits, so a tag that someone moves cannot change what runs with your secrets; Dependabot can keep them up to date.

If `package.json` has a `packageManager` field, leave `version` out. With npm, remove the `pnpm/action-setup` step, use `cache: npm`, `npm ci` and `npm run ..`, and `npx composure`.

## Before the first run

Do the [first deploy](./deploying#the-first-deploy) by hand. It creates the Worker, gives it its secrets and sets the endpoint, which the workflow never touches.

Then create an environment named `production` in the repository (Settings → Environments), limit it to the `main` branch, and add these secrets to it:

| Secret | |
|---|---|
| `CLOUDFLARE_API_TOKEN` | An [API token](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) from the **Edit Cloudflare Workers** template, for this account only. |
| `CLOUDFLARE_ACCOUNT_ID` | Shown in the Cloudflare dashboard. |
| `DISCORD_TOKEN` | The production application's bot token, for Sync. |

Only the `deploy` job can read them, and only the step that needs each one gets it. Add required reviewers to the environment if someone should approve each deploy. Commands with a [scope](./deploying#scopes) also need their `COMPOSURE_SCOPE_<NAME>`, which is not a secret.

## The order

**Build in CI.** GitHub sets `CI`, so `vite build` compares your handlers with `composure.handlers.json` and fails, in the pull request, when buttons already sent would stop working or do something else. Commit that file. [The Handler Lock](./deploying#the-handler-lock) says what to do when it fails.

**Sync after the deploy.** A new Command then appears once the bot can answer it. `--yes` applies the plan without asking, deletions included: a Command you removed from the code is removed from Discord. To look first, run `pnpm exec composure sync --check`, which changes nothing and exits with 2 when Discord is out of date.

**Migrations before the deploy**, if you use [D1](./storage#d1): `pnpm exec wrangler d1 migrations apply my-bot --remote`, with an API token that may also edit D1. The old version still runs at that moment, so make changes it can live with.

## Node, Bun and Docker

Keep the `check` job and the Sync step, and replace `pnpm run deploy` with your host's own step. For a [Docker](./docker) image that is a build and a push; the build checks the handlers as well.
