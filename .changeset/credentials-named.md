---
"composurejs": patch
---

`credentialsFromEnv` trims its values, so a secret pasted with a newline works, and names `DISCORD_PUBLIC_KEY` when it is malformed, not only when it is missing.
