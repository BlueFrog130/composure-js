---
"@composurejs/vite": minor
---

The Default Server shuts down within its grace period, whatever clients do with their connections:

- An idle or half-sent connection no longer holds up shutdown on Node, so Background Work finishes instead of being killed by the platform. One grace period (`shutdownGrace`, 30 s) now covers requests being answered and Background Work together; requests in flight still get their answer, and what is dropped at the end is logged.
- As a container's first process (PID 1), the server exits after shutdown instead of waiting to be killed.
- `serve()` rejects when its port is taken, treats an empty `PORT` as 3000, and names `PORT` when it is not a port number.
- The App's Credentials are resolved at startup: a missing or malformed `DISCORD_PUBLIC_KEY` is logged then, not at the first Interaction. The server stays up, and tries again on each request.
- Responses carry `content-length`, and `serve({ keepAliveTimeout })` sets how long idle connections stay open, for servers behind a proxy that reuses them.
