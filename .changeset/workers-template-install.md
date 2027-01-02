---
"create-composurejs": patch
---

A new Cloudflare Workers bot installs on pnpm 11 and later: the starter writes a `pnpm-workspace.yaml` that allows the install scripts of `esbuild` and `workerd`. When an install fails, the starter prints what the package manager said and lists the install command under "Next steps".
