---
"composurejs": minor
"@composurejs/cli": patch
"@composurejs/vite": patch
---

When the bot is not in a server Commands are synced to, `composure sync` and dev Sync say so and print the link that adds it, instead of Discord's `50001 Missing Access`. `installLink(applicationId, guildId?)` from `composurejs/sync` makes that link.
