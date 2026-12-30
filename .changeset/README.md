# Changesets

Every change to a published package (`composurejs`, `@composurejs/vite`, `@composurejs/cli`,
`@composurejs/eslint-plugin`, `create-composurejs`) comes with a changeset: run `pnpm changeset`, pick the packages and the bump,
and describe the change for users. All of them release together at one version (ADR 0021). Releases are cut from them by `.github/workflows/release.yml`.
