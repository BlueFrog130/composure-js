---
"composurejs": minor
---

`app.onCustomId((c, id) => ..)` answers clicks, selections and modal submits whose `custom_id` no handler wrote, such as buttons your bot sent with another library. Return `undefined` for an id you don't know, and the user sees "This message is outdated." as before.
