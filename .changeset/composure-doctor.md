---
"@composurejs/cli": minor
---

Add `composure doctor`, which checks what a bot needs to answer (env files, token, public key, servers, endpoint, and that the App loads) and says how to fix each problem, and `composure endpoint <url>`, which sets the application's Interactions Endpoint URL after showing the old and new one and asking. The exported `Ui` interface has two new methods, `ok` and `error`.
