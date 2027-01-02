---
"@composurejs/vite": patch
---

Errors thrown in a handler, and in code after one, now point to the line and column they were written on, in `vite dev`, under Vitest and in builds with source maps.
