---
"composurejs": minor
---

`<UserSelect>`, `<RoleSelect>`, `<MentionableSelect>` and `<ChannelSelect>` pass `onSelect` the users, roles and channels that were chosen, as Options and Form Fields already do, instead of their ids. In tests, `res.select(..)` and `component(id).values(..)` fill in their data from an id or an object.

**Migrating:** use `user.id` where your handler took the id: `onSelect={(c, [user]) => ban(user.id)}`. A handler annotated with `string[]` is now a type error. Selects in a `<Modal>` written without a Form still submit ids.
