---
"@composurejs/cli": minor
"@composurejs/vite": minor
---

`composure sync` and dev Sync read `root`, `resolve`, `define` and `composure({ app })` from your Vite config, so an App that uses an alias, a `define` or its own path syncs as it builds. `--app` still wins. The App is now loaded in `--mode`, and as in production (`import.meta.env.DEV` is `false`) unless it is `development` or `NODE_ENV` says otherwise.
