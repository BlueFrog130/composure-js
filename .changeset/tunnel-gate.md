---
"@composurejs/vite": minor
---

While `vite dev` has a tunnel, requests from outside your machine reach only the App: POSTs to `/interactions` and `/events`. Everything else Vite serves answers 404 there, and WebSockets are dropped; `localhost` is unchanged. If your App sets `eventsPath`, set the new `dev.eventsPath` to the same path. `vite dev` opened at a LAN address also gets the 404 while a tunnel is on.
