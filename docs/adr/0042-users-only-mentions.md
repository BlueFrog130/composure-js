# Messages ping users only, unless the App or the message says otherwise

Bots repeat what people type: a name, a reason, a server's name. Without `allowed_mentions`, Discord decides what that text may ping, and its default depends on the message. Interaction responses and follow-ups parse users only. Messages sent with the bot token, or through an incoming webhook, parse users, roles and `@everyone`, as far as the bot's permissions go. An edit that leaves the field out is parsed with the default of the message it edits, whatever that message allowed when it was sent, so a click's update of a message the bot posted in a channel falls back to all three.

**Decision.** Every message composurejs sends says who it may ping: `{ parse: ["users"] }` by default, `new App({ allowedMentions })` for a whole bot, and `<Message allowedMentions>` or REST's `allowed_mentions` for one message, which wins. This covers answers, updates, the Fallback and error messages, deferred answers, `c.client`, and the Endpoints that take a message (`createMessage`, `editMessage`, `executeWebhook`, `createForumPost`), for `c.bot` and for a Bot Client made by hand. The field is added where a message leaves (`respond` and `withMentions` in `response.ts`), not at render, because one rendered View can go out in several ways and REST fields are merged in after it.

Interaction responses say it too, although Discord's default for them is the same today: one rule needs no table of message kinds, and an App's own setting has to be sent anyway.

**Edits.** An edit says who it may ping only when it has `content` or `components`. Changing only flags or attachments leaves the text and its mentions as they are.

**Replies.** With `allowed_mentions` in the body, Discord pings the author of the message replied to only when `replied_user` says so; without it, it does. So a message with a `message_reference` gets `replied_user: true` whenever the setting parses users, and sending a reply did not change. The docs do not spell out this last default; `replied_user` is sent either way, so nothing depends on it.

**Raw requests** (`bot.request(ROUTES.createMessage, { body })`) go out as written.

Rejected: nobody by default (`parse: []`), since answers that mention the person they are about are common and pinging one user is rarely harmful; escaping `@everyone` in text, which changes what the message says and misses roles; a warning for text that holds a mention, which would fire for the bots that mean it.
