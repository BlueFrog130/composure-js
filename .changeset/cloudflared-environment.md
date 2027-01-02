---
"@composurejs/vite": patch
---

The Dev Loop runs cloudflared with a minimal environment (paths, proxies, certificates, its own `TUNNEL_*` settings) instead of everything `vite dev` has, which includes the bot's secrets, and checks a cached download against its pinned SHA-256 each time it is used.
