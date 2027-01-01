# The Tunnel Gate: requests through the Tunnel reach only the App's endpoints

Amends [ADR 0031](./0031-dev-loop-rebuilt.md), which relied on Vite's `allowedHosts` to guard the dev server.

The Tunnel gives `vite dev` a public URL, and `vite dev` is not a public server: it serves the project's source and files, HMR's WebSocket, and with `@cloudflare/vite-plugin` a local explorer of the Worker's bindings. `allowedHosts` keeps out hosts other than the Tunnel's, so everything that came through the Tunnel was served. While the Dev Loop has a Tunnel, a gate now stands before all of it. A request from outside the machine passes only as a POST to `/interactions` or the events path. Anything else gets a 404, and an upgrade or CONNECT is dropped without an answer. The 404 says why in one line, for a developer who opened the server at a LAN address.

**Who is outside.** Every connection comes from the local machine, cloudflared's too, so the socket's address says nothing. A request is the developer's own only when its `Host` (and HTTP/2's `:authority`) is `localhost`, `*.localhost`, 127.0.0.0/8 or `[::1]`, and it carries none of the headers a proxy adds (`x-forwarded-*`, `cf-*`, `forwarded`, `via`, `x-real-ip`), because a tunnel can be set to send `Host: localhost`. Whatever is missing or unusual counts as outside. A tunnel of raw TCP leaves no trace and is not recognized; the guide says so.

**What passes.** The raw request target up to `?` must equal an allowed path. Nothing is decoded or normalized, so there is no second reading for a later middleware to disagree with. The paths are those Repoint sends Discord to, prefixed with the Tunnel URL's own path if it has one, and the events path. That one is set on the App, which the plugin may not be able to load (a Worker's runs in workerd), so it is `/events` unless `dev.eventsPath` says otherwise. The first refused POST logs a warning naming the option, since Discord's retries would fail silently otherwise.

**Where it stands.** The gate wraps the HTTP server's `emit`, so it runs before every middleware and every `upgrade` listener, whoever added them and in whatever order. Vite adds its CORS middleware and HMR's listener before any plugin is called, and another plugin may be listed first. HMR's own port, when one is configured, is not tunnelled.

Rejected:
- A middleware registered first by an `enforce: "pre"` plugin: it runs after Vite's own and after any plugin that also asks to be first, and does not see upgrades.
- A second HTTP server for the Tunnel that proxies only the two paths. It would recognize even raw TCP, but a named tunnel's route and a `{ url }` tunnel point at Vite's port, which the developer set up, so they would stay open.
- Comparing the `Host` with the Tunnel's: it is unknown until the Tunnel opens, and misses tunnels that rewrite it.
- Denying known paths (`/@fs`, `/src`, ..): the list is Vite's and every plugin's, and grows.
- Reading `eventsPath` from the App through `runnerImport`, as dev Sync does: the gate must be up before the App loads, and when it fails to.
