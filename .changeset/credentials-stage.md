---
"@composurejs/vite": minor
---

`vite dev` checks `DISCORD_TOKEN` and `DISCORD_PUBLIC_KEY` against the Dev Application before it opens a tunnel, and names where each is set when they don't match. A missing public key is read from Discord with the token: `server()` uses it, and for a Worker the line to add to `.env.local` is printed. It also warns when `.dev.vars` hides `.env.local` from the Worker, or the key is set only in the shell.
