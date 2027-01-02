---
"@composurejs/vite": patch
---

A custom `dev.tunnel` function that throws at once is logged as `tunnel failed: ...`. It used to stop `vite dev` with an unhandled rejection 30 seconds later.
