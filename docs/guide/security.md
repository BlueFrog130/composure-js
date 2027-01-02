---
title: "Security for Discord bots: clicks, permissions and secrets"
description: "What composurejs checks for you, and what your handlers must: who clicked, their permissions, autocomplete values, secrets and repeated requests."
---

# Security

Every request is checked before any of your code runs: its signature must be Discord's for your application, its timestamp at most 5 minutes off (`maxSignatureAge`), and its body at most 1 MiB. So you know that Discord sent an Interaction and who the user is. Whether that user may do what they ask is up to your handlers.

## Who clicked

Anyone who sees a message can press its buttons, not only the person who ran the Command. Say in the handler who may:

- **One person**: capture their id and compare it, `c.user.id === owner`, as the [counter](./views) does. Or answer with `c.ephemeral(..)`, which only they can see.
- **Members with a permission**: `c.can(Permission.BanMembers)`.

A button keeps working for as long as its message exists, and remembers only what it captured. Look up everything else again on the click: whether the item still exists, what it costs now, whether the member may still do this.

Captured values are in the button's `custom_id`, which anyone who sees the message can read with a bit of effort. Carry ids there, not secrets.

## Permissions

`defaultMemberPermissions` decides who sees a Command *by default*. Server admins can change it for each role, member and channel (Server Settings → Integrations), and it says nothing about buttons. For anything that matters, check in code too. [Middleware](./middleware#permissions) on an App covers its Commands and every button they render:

```tsx twoslash
import { App, command, Ephemeral, middleware, option, Permission, UserError } from "composurejs"
import { banMember } from "composurejs/rest"
// ---cut---
const ban = command({
  name: "ban",
  description: "Ban a member",
  contexts: ["guild"],
  defaultMemberPermissions: Permission.BanMembers, // who sees it
  options: { user: option.user("Who") },
  handler: async (c, { user }) => {
    const theirs = BigInt(user.member?.permissions ?? 0)
    if (theirs & Permission.BanMembers) throw new UserError("That's another moderator.")
    await banMember(c.bot, c.guildId!, user.id, {}, { reason: `/ban by ${c.user.username} (${c.user.id})` })
    return `Banned ${user.username}.`
  },
})

const modsOnly = middleware((c, next) => (c.can(Permission.BanMembers) ? next() : Ephemeral("Mods only."))) // who may use it
export const moderation = new App().use(modsOnly).command(ban)
```

Discord compares the *bot's* permissions and highest role with the target's, never your user's. A member who may not act on someone in Discord could do it through your bot, so decide who may act on whom. Put the user in the `reason`: the audit log names only the bot.

### Handlers sent outside a Command

A button runs the Middleware of the Command that rendered it. A message sent from anywhere else (a [Webhook Event](./events), a scheduled job, a `BotClient` of your own) belongs to no Command, so its buttons run only the root App's Middleware, and `modsOnly` above doesn't cover them. Check in those handlers themselves:

```tsx twoslash
import { Button, Permission, Row } from "composurejs"
declare function approve(id: string): Promise<void>
// ---cut---
export const Approve = ({ id }: { id: string }) => (
  <Row>
    <Button
      onClick={async (c) => {
        if (!c.can(Permission.ManageGuild)) return c.ephemeral("Only admins can approve.")
        await approve(id)
        return c.reply(`Approved by ${c.user.username}.`)
      }}
    >
      Approve
    </Button>
  </Row>
)
```

## What users type

- **Autocomplete only suggests.** The user can send any text, so look the value up in the Command's handler and refuse one you don't know. Suggest only what this user may see: a list of private projects is private in the suggestions too. To limit a value to a fixed set, use [`.choices(..)`](./commands#options), which Discord enforces.
- **Text you repeat** can't ping a role or `@everyone`, because [messages ping users only](./responses#who-a-message-pings) unless you say otherwise. Keep it so for anything a user typed. It can still hold formatting, such as a link with a harmless looking name: `escapeMarkdown(text)` shows it as typed.
- **Modal values** are typed from your [Form](./views#forms) and checked against it. Without a Form, or with one made where the modal renders, check them yourself.
- **Pass values to SQL as parameters**, as in [D1](./storage#d1), never as part of the query.
- **Don't fetch a URL a user typed** from a server inside your own network. It can name machines only that server reaches. Uploaded files come from Discord's own hosts.

## Secrets

- **The bot token** is full control of your bot. Keep it in your platform's secret store and the two gitignored [env files](./local-dev#env-files), use a [separate application](./local-dev#options) for development, and reset it in the Developer Portal if it leaks.
- **An Interaction's token** lets whoever has it write as your bot, in that conversation, for 15 minutes. It is in `c.interaction`, `c.raw` and `c.client`, so don't log those or send them to an error tracker. composurejs never logs it, and its errors leave out the URLs that contain it.
- **Your own logs**: log ids, not what people wrote. Each entry [already says](./logging) who and where.

## Repeated requests

Assume a handler can run twice for the same wish. Users double-click, Webhook Events are sent again when Discord got no answer, and a signed request stays valid until its timestamp is too old. Where twice would hurt (money, a prize, a role that runs out), make the second time do nothing: [Doing something once](./storage#doing-something-once) shows how. To keep someone from running an expensive Command over and over, add a [cooldown](./storage#cooldowns).

## Keep up to date

Security fixes ship in the latest version only. Update the `composurejs` packages together, and report a vulnerability [privately](https://github.com/BlueFrog130/composure-js/security/policy).
