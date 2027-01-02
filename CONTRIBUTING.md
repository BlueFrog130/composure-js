# Contributing

```sh
pnpm install
pnpm test        # builds the packages, then every test (incl. building and running the example per target)
pnpm typecheck
node scripts/check-templates.mjs   # after pnpm build: a new bot per template from the packed packages (--pm npm|pnpm@10.28.0|bun)
pnpm size        # bundle budgets
pnpm -C docs build                 # the guide; type-checks every twoslash snippet
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) says how it works and where each part is. Read
`CONTEXT.md` (the words) and the ADRs in [docs/adr](docs/adr/README.md) (the decisions) before
changing behavior; record a new decision as the next ADR. The rules to keep to are in `CLAUDE.md`.

## Releasing

The published packages release together at one version, with
[Changesets](https://github.com/changesets/changesets).
A change to a published package (`composurejs`, `@composurejs/vite`, `@composurejs/cli`,
`@composurejs/eslint-plugin`, `create-composurejs`) needs a changeset: `pnpm changeset`. On `main`,
the release workflow opens a "Version Packages" PR that applies them (versions and changelogs);
merging it publishes to npm through trusted publishing, with provenance. Never bump versions by
hand; `node scripts/check-versions.mjs` (in CI) checks that they agree. A new published package goes
in `fixed` in `.changeset/config.json`.

Every push to `main` runs [`release.yml`](.github/workflows/release.yml): CI, then the version PR or
the publish, then the bot's deploy (ADR 0046). Two things to know:

- GitHub starts no workflow for a PR that a workflow opened, so the "Version Packages" PR has no CI
  run. Close and reopen it to start one.
- Runs queue, and GitHub keeps only the newest one waiting. While a publish waits for approval,
  later pushes wait as well, so approve or reject it soon. If the run of a merged "Version Packages"
  PR was replaced while it waited, re-run it from the Actions tab.

### Settings the workflows rely on

These live outside the repository, and only its owner can change them:

1. **GitHub environment `npm`** (Settings → Environments): add yourself as a required reviewer, and
   limit deployment branches to `main`. Create it before the first release that uses it: GitHub
   otherwise creates it on first use, without any protection.
2. **npm trusted publisher**, for each of the five packages (npmjs.com → package → Settings →
   Trusted Publisher): repository `BlueFrog130/composure-js`, workflow `release.yml`, environment
   `npm`. The environment must match the job's, or npm can refuse the publish; naming it also stops
   any other job from publishing. A new package needs the same.
3. **Branch protection for `main`** (Settings → Rules): require a pull request and the checks
   `check (22)`, `check (24)`, `check (26)` and `packed`, and block force pushes.
4. **Allow GitHub Actions to create and approve pull requests** (Settings → Actions → General), for
   the "Version Packages" PR.
5. **GitHub environment `bot`**: limit deployment branches to `main`. It holds the deploy's secrets
   ([bot.yml](.github/workflows/bot.yml)).
