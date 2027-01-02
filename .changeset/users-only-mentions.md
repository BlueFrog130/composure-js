---
"composurejs": minor
---

Messages now ping users only, never roles or `@everyone`, unless you say otherwise. Before, messages sent with `c.bot` or a webhook, and edits of them, could ping everyone with text a user typed. Set it for the whole bot with `new App({ allowedMentions })`, or per message with `<Message allowedMentions>` and REST's `allowed_mentions`.

**Migrating:** for messages meant to ping roles or everyone, set `new App({ allowedMentions: { parse: ["users", "roles", "everyone"] } })`, or the same on those messages only. Tests that compare a whole response body now also see `allowed_mentions`.
