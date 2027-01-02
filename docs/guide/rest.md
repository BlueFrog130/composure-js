---
title: "Discord REST API client in TypeScript"
description: "Call Discord's REST API with typed endpoint functions: follow-up messages, the bot client, retries, rate limits, and endpoints that aren't wrapped."
---

# REST

Two clients reach Discord's REST API from a handler:

- **`c.client`**, the Interaction Client: follow-ups and the original response, authorized by the Interaction's token. It needs no bot token and works for 15 minutes.
- **`c.bot`**, the Bot Client: everything else, authorized by `DISCORD_TOKEN`. Without a token it throws, naming the variable.

Endpoints are functions in `composurejs/rest` that take a client first, so a bundle keeps only the ones it calls:

```tsx twoslash
import { command, option, Text } from "composurejs"
import { addMemberRole, createMessage } from "composurejs/rest"
const LOG_CHANNEL = "123456789012345678"
const MEMBER_ROLE = "234567890123456789"
// ---cut---
export const verify = command({
  name: "verify",
  description: "Verify a member",
  options: { user: option.user("Who") },
  handler: async (c, { user }) => {
    await addMemberRole(c.bot, c.guildId!, user.id, MEMBER_ROLE, { reason: `Verified by ${c.user.username}` })
    await createMessage(c.bot, LOG_CHANNEL, <Text>✅ {user.displayName} was verified</Text>)
    await c.client.followup(c.ephemeral("A note just for you"))
    return `${user.displayName} is verified`
  },
})
```

Message bodies take a View, which is rendered and checked like a response, files included. They also take text or a raw JSON body. Request and response types come from Discord's OpenAPI spec: hover a call to see them.

## Replies and other message fields

What a View or text doesn't write goes in a last argument, `fields`: a reply, `allowed_mentions`, flags, or a webhook's name and avatar. Messages [ping users only](./responses#who-a-message-pings) unless `allowed_mentions` says otherwise; a reply also pings the author it replies to.

```tsx twoslash
import { Text } from "composurejs"
import { type BotClient, createMessage, executeWebhook } from "composurejs/rest"
declare const bot: BotClient
declare const channelId: string, messageId: string, webhookId: string, webhookToken: string
// ---cut---
await createMessage(bot, channelId, <Text>Fixed in 1.2</Text>, { message_reference: { message_id: messageId } })

await executeWebhook(
  bot,
  webhookId,
  webhookToken,
  <Text>1.2 is out</Text>,
  {}, // query: thread_id, wait
  { username: "Releases", avatar_url: "https://example.com/releases.png" },
)
```

## Threads and channel permissions

A ticket command, for example: a private channel that only the member and the moderators see, with a thread for the moderators. Permission sets take `Permission` flags.

```tsx twoslash
import { command, mention, Permission, Text } from "composurejs"
import { createGuildChannel, createMessage, createThread, editChannelPermissions } from "composurejs/rest"
const MODERATORS = "234567890123456789"
// ---cut---
export const ticket = command({
  name: "ticket",
  description: "Talk to the moderators",
  handler: async (c) => {
    const guildId = c.guildId!
    const see = Permission.ViewChannel | Permission.SendMessages
    const channel = await createGuildChannel(c.bot, guildId, {
      name: `ticket-${c.user.username}`,
      permission_overwrites: [
        { id: guildId, type: 0, deny: Permission.ViewChannel }, // 0: a role; the guild's id is @everyone
        { id: c.user.id, type: 1, allow: see }, // 1: a member
      ],
    })
    await editChannelPermissions(c.bot, channel.id, MODERATORS, { type: 0, allow: see })
    await createThread(c.bot, channel.id, { name: "Moderators", type: 12 }) // 12: private
    await createMessage(c.bot, channel.id, <Text>What can we help with?</Text>)
    return c.ephemeral(`Opened ${mention.channel(channel)}`)
  },
})
```

- Everything about a thread that is also about a channel uses the channel Endpoints with the thread's id: `createMessage`, `modifyChannel(bot, threadId, { archived: true, locked: true })`, `deleteChannel`.
- `createForumPost(bot, forumId, { name, message: <Report /> })` posts in a forum channel; `createThreadFromMessage` starts a thread from a message.

## Errors, retries and rate limits

- A failed request throws `DiscordApiError` with `status`, Discord's `code` (50013 is Missing Permissions) and the route template. It never contains the URL, which can hold a token.
- Each attempt waits up to 10 seconds for a complete answer, then throws `RequestTimeoutError` (`new App({ requestTimeout })`, or `timeout` on a client built by hand).
- When the network fails, it throws `TransportError` with the route template and the runtime's `code` (`ECONNRESET`, `ENOTFOUND`, ...), if it gave one. The runtime's own error is left out, since it can hold the URL.
- An empty path parameter, `.` or `..` throws before anything is sent: the URL would name another endpoint.
- Requests that are safe to repeat (everything but POST) are retried twice on a network error, a timeout or a 5xx. A POST is never retried, since it could send a message twice.
- Requests share out Discord's rate limits by themselves: send 25 messages with `Promise.all`, and each goes as soon as its channel allows, in order. Nothing to queue or count.
- A rate limit that ends more than 2 seconds later throws `RateLimitedError` instead (`new App({ maxRateLimitWait })`, in ms, or the same option on a client built by hand). A burst over several shorter windows takes as long as they do, so run one deferred or in the background.

## Endpoints that aren't wrapped

Any route in Discord's API works through `route` and `request`, typed from the spec by its operationId: the method and path must be that operation's, and `params`, `query` and `body` what it takes.

```ts twoslash
import { BotClient, route } from "composurejs/rest"
declare const bot: BotClient
// ---cut---
const getPruneCount = route("GET", "/guilds/{guild_id}/prune", "preview_prune_guild")

const { pruned } = await bot.request(getPruneCount, { params: { guild_id: "123456789012345678" }, query: { days: 30 } })
```

Copy the path and operationId from the [spec](https://github.com/discord/discord-api-spec); a typo in either does not compile.

## Outside a handler

```ts twoslash
import { BotClient, getCurrentUser } from "composurejs/rest"
// ---cut---
const bot = new BotClient(process.env.DISCORD_TOKEN!)
const me = await getCurrentUser(bot)
console.log(me.username)
```

## The Endpoints

Each is checked against Discord's spec in CI. Those that return a list return an empty one when there is nothing. Those that change something take `{ reason }` last, for the audit log.

| | |
| --- | --- |
| Channels | `getChannel`, `modifyChannel`, `deleteChannel`, `triggerTyping`, `createDM`, `getGuildChannels`, `createGuildChannel` |
| Channel permissions | `editChannelPermissions`, `deleteChannelPermission` |
| Threads | `createThread`, `createThreadFromMessage`, `createForumPost`, `joinThread`, `leaveThread`, `addThreadMember`, `removeThreadMember`, `getThreadMember`, `listThreadMembers`, `getActiveThreads`, `getPublicArchivedThreads`, `getPrivateArchivedThreads`, `getJoinedPrivateArchivedThreads` |
| Messages | `createMessage`, `editMessage`, `deleteMessage`, `bulkDeleteMessages`, `getMessage`, `getMessages`, `crosspostMessage`, `getPins`, `pinMessage`, `unpinMessage` |
| Reactions and polls | `addReaction`, `removeOwnReaction`, `removeReaction`, `removeEmojiReactions`, `removeAllReactions`, `getReactions`, `getPollVoters`, `endPoll` |
| Guilds | `getGuild`, `modifyGuild`, `getAuditLog`, `getCurrentUserGuilds`, `leaveGuild` |
| Members and bans | `getMember`, `listMembers`, `searchMembers`, `modifyMember`, `modifyCurrentMember`, `addMemberRole`, `removeMemberRole`, `kickMember`, `banMember`, `unbanMember`, `bulkBanMembers`, `getBan`, `getBans` |
| Roles | `getRoles`, `getRole`, `createRole`, `modifyRole`, `deleteRole` |
| Invites | `createInvite`, `getInvite`, `deleteInvite`, `getChannelInvites`, `getGuildInvites` |
| Emojis | `getGuildEmojis`, `getGuildEmoji`, `createGuildEmoji`, `modifyGuildEmoji`, `deleteGuildEmoji`, and the same with `Application` for the bot's own |
| Scheduled events | `getScheduledEvents`, `getScheduledEvent`, `createScheduledEvent`, `modifyScheduledEvent`, `deleteScheduledEvent`, `getScheduledEventUsers` |
| Webhooks | `createWebhook`, `getChannelWebhooks`, `getGuildWebhooks`, `getWebhook`, `modifyWebhook`, `deleteWebhook`, `executeWebhook` |
| Monetization | `getEntitlements`, `getEntitlement`, `consumeEntitlement`, `createTestEntitlement`, `deleteTestEntitlement`, `getSkuSubscriptions`, `getSkuSubscription` |
| The bot | `getCurrentUser`, `modifyCurrentUser`, `getUser`, `getCurrentApplication`, `editCurrentApplication`, `getGlobalCommands`, `getGuildCommands`, `bulkOverwriteGlobalCommands`, `bulkOverwriteGuildCommands` |
