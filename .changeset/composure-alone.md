---
"@composurejs/vite": minor
---

`vite build` with only `composure()` in `plugins` says to add `server()` or `cloudflare()`, as does `vite dev`. With `server()`, the build fails when the App's module is missing or does not export the App, instead of building a server that crashes on start.
