---
"composurejs": minor
---

Deliver every deferred answer the same way, and never leave the user without one:

- `c.client.followup`, `deleteOriginal` and `getOriginal` retry while Discord has not registered the first answer yet (404), as `editOriginal` did, and all of them stop retrying a few seconds after the Interaction.
- Work in `c.defer` can return `c.reply(..)` or a raw message response. Work in `c.deferUpdate` can return `c.reply(..)` or `c.ephemeral(..)` for a new message, or nothing to change nothing.
- An Error Renderer whose output is invalid after a deferral, and an empty or over-long `UserError`, fall back to a message Discord accepts.
- Text over 2000 characters is an error before it is sent.
- Middleware that answers an autocomplete Interaction with a message shows no choices instead of an invalid answer.
- `Update` and `c.deferUpdate` from a modal a Command opened are errors that say why.
- Without a platform `waitUntil`, deferred work starts only once Discord accepted the deferral.

When Discord refuses an answer sent through the callback endpoint, the log entry carries the failure as `error` (with its `status`, `code`, `route` and `errors`), as every other entry does, instead of spreading those fields over the entry.
