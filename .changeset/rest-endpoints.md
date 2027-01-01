---
"composurejs": minor
---

About 50 more REST Endpoints in `composurejs/rest`: threads and forum posts, channel permission overwrites, reactions, polls, invites, guild and application emojis, bans, scheduled events, the audit log, entitlements and subscriptions, and the bot's guilds.

- `createMessage`, `editMessage` and `executeWebhook` take the fields a View doesn't write as a last argument: `{ message_reference: { message_id } }` replies, `{ username, avatar_url }` renames a webhook.
- Permission sets take `Permission` flags: `createRole`, `modifyRole`, `createGuildChannel`, `modifyChannel` and `editChannelPermissions`.
- Endpoints that list something return an empty array where they returned `null`. If you wrote `?? []`, you can drop it.
