// The Endpoints (ADR 0006), by Discord's resources. Plain functions taking the client first, so a bundle keeps only those it calls. Their
// routes are in routes.ts.
import type { Upload } from "../message-parts.ts";
import { withMentions } from "../response.ts";
import { type MessageInput, toMessageBody } from "./message.ts";
import type { Query, RequestBody, ResponseBody, RestClient } from "./client.ts";
import * as ROUTES from "./routes.ts";
import type { components } from "./schema.d.ts";

/** Every Endpoint's route by function name: `bot.request(ROUTES.getGuild, { params })`. */
export { ROUTES };

type R = typeof ROUTES;
type Res<K extends keyof R> = Promise<ResponseBody<R[K]["op"]>>;
type Body<K extends keyof R> = RequestBody<R[K]["op"]>;
type Q<K extends keyof R> = Query<R[K]["op"]>;
type List<K extends keyof R> = Promise<NonNullable<ResponseBody<R[K]["op"]>>>;
type Schema<K extends keyof components["schemas"]> = components["schemas"][K];

/** Options every mutating Endpoint takes. */
export interface Audit {
  /** Shown in the guild's audit log. */
  reason?: string;
}

/** A set of permissions: flags of `Permission`, combined with `|`, or Discord's decimal string. */
export type PermissionSet = bigint | string | number;

/** Permissions of one role or member in a channel: what it allows and denies over the guild's roles. */
export type Overwrite = WithPermissions<Schema<"ChannelPermissionOverwriteRequest">>;

/** A request body whose permissions may be bigints; the spec types them as numbers. */
type WithPermissions<T> = T extends unknown
  ? { [K in keyof T]: K extends "allow" | "deny" | "permissions" ? T[K] | PermissionSet : K extends "permission_overwrites" ? Overwrite[] | null : T[K] }
  : never;

/** Fields of a message that its View or text does not write: a reply's `message_reference`, `allowed_mentions`, a webhook's `username`. */
export type MessageFields<Body> = Body extends unknown ? Omit<Body, "content" | "embeds" | "components" | "attachments"> : never;

/** Discord's spec lets a list be `null`, for an empty one. */
const listOf = async <T>(items: Promise<T[] | null>): Promise<T[]> => (await items) ?? [];

/** Renders `message` and sets `fields` beside it. Flags add up, since a View brings its own. */
async function renderWith(
  rest: RestClient,
  message: MessageInput<object>,
  fields: { flags?: number | null },
): Promise<{ body: Record<string, unknown>; files: readonly Upload[] }> {
  const { json, files } = await toMessageBody(message, { route: rest.route });
  const flags = ((json.flags as number | undefined) ?? 0) | (fields.flags ?? 0);
  return { body: withMentions({ ...json, ...fields, ...(flags !== 0 && { flags }) }, rest.allowedMentions), files };
}

// ---- Channels ------------------------------------------------------------------------------

export const getChannel = (rest: RestClient, channelId: string): Res<"getChannel"> => rest.request(ROUTES.getChannel, { params: { channel_id: channelId } });

export const modifyChannel = (rest: RestClient, channelId: string, body: WithPermissions<Body<"modifyChannel">>, audit: Audit = {}): Res<"modifyChannel"> =>
  rest.request(ROUTES.modifyChannel, { params: { channel_id: channelId }, body: body as Body<"modifyChannel">, ...audit });

export const deleteChannel = (rest: RestClient, channelId: string, audit: Audit = {}): Res<"deleteChannel"> =>
  rest.request(ROUTES.deleteChannel, { params: { channel_id: channelId }, ...audit });

export const triggerTyping = (rest: RestClient, channelId: string): Res<"triggerTyping"> => rest.request(ROUTES.triggerTyping, { params: { channel_id: channelId } });

/** Opens (or returns) the DM channel with a user. */
export const createDM = (rest: RestClient, userId: string): Res<"createDM"> => rest.request(ROUTES.createDM, { body: { recipient_id: userId } });

// ---- Permission overwrites ----------------------------------------------------------------------

/**
 * Sets what one role (`type: 0`) or member (`type: 1`) may do in a channel, replacing its overwrite:
 * `{ type: 1, allow: Permission.ViewChannel | Permission.SendMessages }`.
 */
export const editChannelPermissions = (
  rest: RestClient,
  channelId: string,
  overwriteId: string,
  body: WithPermissions<Body<"editChannelPermissions">>,
  audit: Audit = {},
): Res<"editChannelPermissions"> =>
  rest.request(ROUTES.editChannelPermissions, { params: { channel_id: channelId, overwrite_id: overwriteId }, body: body as Body<"editChannelPermissions">, ...audit });

/** Removes a role's or member's overwrite, by the role's or user's id. */
export const deleteChannelPermission = (rest: RestClient, channelId: string, overwriteId: string, audit: Audit = {}): Res<"deleteChannelPermission"> =>
  rest.request(ROUTES.deleteChannelPermission, { params: { channel_id: channelId, overwrite_id: overwriteId }, ...audit });

// ---- Threads ------------------------------------------------------------------------------------

/** A thread's settings: everything a new one takes but a forum post's message. */
export type ThreadBody = Schema<"CreateTextThreadWithoutMessageRequest">;

/** A forum or media channel's post: its first message takes a View like any other. */
export interface ForumPost extends Omit<Schema<"CreateForumThreadRequest">, "message"> {
  message: MessageInput<Schema<"BaseCreateMessageCreateRequest">>;
}

/**
 * Starts a thread without a message: `{ name, type: 12 }` is private (11 public, 10 announcement).
 * Archive, lock or rename it with {@link modifyChannel}, and send to it with {@link createMessage}.
 */
export const createThread = (rest: RestClient, channelId: string, body: ThreadBody, audit: Audit = {}): Res<"createThread"> =>
  rest.request(ROUTES.createThread, { params: { channel_id: channelId }, body, ...audit });

/** Posts in a forum or media channel: a thread with its first message. */
export async function createForumPost(rest: RestClient, channelId: string, { message, ...thread }: ForumPost, audit: Audit = {}): Res<"createThread"> {
  const { json, files } = await toMessageBody(message, { route: rest.route });
  return rest.request(ROUTES.createThread, { params: { channel_id: channelId }, body: { ...thread, message: withMentions(json, rest.allowedMentions) }, files, ...audit });
}

/** Starts a thread from a message, which gives the thread its id. */
export const createThreadFromMessage = (
  rest: RestClient,
  channelId: string,
  messageId: string,
  body: Body<"createThreadFromMessage">,
  audit: Audit = {},
): Res<"createThreadFromMessage"> => rest.request(ROUTES.createThreadFromMessage, { params: { channel_id: channelId, message_id: messageId }, body, ...audit });

export const joinThread = (rest: RestClient, channelId: string): Res<"joinThread"> => rest.request(ROUTES.joinThread, { params: { channel_id: channelId } });

export const leaveThread = (rest: RestClient, channelId: string): Res<"leaveThread"> => rest.request(ROUTES.leaveThread, { params: { channel_id: channelId } });

export const addThreadMember = (rest: RestClient, channelId: string, userId: string): Res<"addThreadMember"> =>
  rest.request(ROUTES.addThreadMember, { params: { channel_id: channelId, user_id: userId } });

export const removeThreadMember = (rest: RestClient, channelId: string, userId: string): Res<"removeThreadMember"> =>
  rest.request(ROUTES.removeThreadMember, { params: { channel_id: channelId, user_id: userId } });

export const getThreadMember = (rest: RestClient, channelId: string, userId: string, query: Q<"getThreadMember"> = {}): Res<"getThreadMember"> =>
  rest.request(ROUTES.getThreadMember, { params: { channel_id: channelId, user_id: userId }, query });

/** Needs the Server Members intent. */
export const listThreadMembers = (rest: RestClient, channelId: string, query: Q<"listThreadMembers"> = {}): Res<"listThreadMembers"> =>
  rest.request(ROUTES.listThreadMembers, { params: { channel_id: channelId }, query });

/** The guild's threads that are not archived. */
export const getActiveThreads = (rest: RestClient, guildId: string): Res<"getActiveThreads"> => rest.request(ROUTES.getActiveThreads, { params: { guild_id: guildId } });

export const getPublicArchivedThreads = (rest: RestClient, channelId: string, query: Q<"getPublicArchivedThreads"> = {}): Res<"getPublicArchivedThreads"> =>
  rest.request(ROUTES.getPublicArchivedThreads, { params: { channel_id: channelId }, query });

/** Needs Manage Threads. */
export const getPrivateArchivedThreads = (rest: RestClient, channelId: string, query: Q<"getPrivateArchivedThreads"> = {}): Res<"getPrivateArchivedThreads"> =>
  rest.request(ROUTES.getPrivateArchivedThreads, { params: { channel_id: channelId }, query });

/** The private archived threads the bot is in. */
export const getJoinedPrivateArchivedThreads = (rest: RestClient, channelId: string, query: Q<"getJoinedPrivateArchivedThreads"> = {}): Res<"getJoinedPrivateArchivedThreads"> =>
  rest.request(ROUTES.getJoinedPrivateArchivedThreads, { params: { channel_id: channelId }, query });

// ---- Messages ------------------------------------------------------------------------------

export const getMessages = (rest: RestClient, channelId: string, query: Q<"getMessages"> = {}): List<"getMessages"> =>
  listOf(rest.request(ROUTES.getMessages, { params: { channel_id: channelId }, query }));

export const getMessage = (rest: RestClient, channelId: string, messageId: string): Res<"getMessage"> =>
  rest.request(ROUTES.getMessage, { params: { channel_id: channelId, message_id: messageId } });

/**
 * Sends a message: text, a View (rendered and checked like a response), or a raw body. `fields` go
 * beside it: `{ message_reference: { message_id } }` replies to a message.
 */
export async function createMessage(
  rest: RestClient,
  channelId: string,
  message: MessageInput<Body<"createMessage">>,
  fields: MessageFields<Body<"createMessage">> = {},
): Res<"createMessage"> {
  return rest.request(ROUTES.createMessage, { params: { channel_id: channelId }, ...(await renderWith(rest, message, fields)) });
}

export async function editMessage(
  rest: RestClient,
  channelId: string,
  messageId: string,
  message: MessageInput<Body<"editMessage">>,
  fields: MessageFields<Body<"editMessage">> = {},
): Res<"editMessage"> {
  return rest.request(ROUTES.editMessage, { params: { channel_id: channelId, message_id: messageId }, ...(await renderWith(rest, message, fields)) });
}

export const deleteMessage = (rest: RestClient, channelId: string, messageId: string, audit: Audit = {}): Res<"deleteMessage"> =>
  rest.request(ROUTES.deleteMessage, { params: { channel_id: channelId, message_id: messageId }, ...audit });

/** Deletes 2-100 messages younger than two weeks. */
export const bulkDeleteMessages = (rest: RestClient, channelId: string, messageIds: string[], audit: Audit = {}): Res<"bulkDeleteMessages"> =>
  rest.request(ROUTES.bulkDeleteMessages, { params: { channel_id: channelId }, body: { messages: messageIds }, ...audit });

/** Publishes a message in an announcement channel to its followers. */
export const crosspostMessage = (rest: RestClient, channelId: string, messageId: string): Res<"crosspostMessage"> =>
  rest.request(ROUTES.crosspostMessage, { params: { channel_id: channelId, message_id: messageId } });

/** `emoji`: `"👍"` or a custom emoji as `name:id`. */
export const addReaction = (rest: RestClient, channelId: string, messageId: string, emoji: string): Res<"addReaction"> =>
  rest.request(ROUTES.addReaction, { params: { channel_id: channelId, message_id: messageId, emoji_name: emoji } });

export const removeOwnReaction = (rest: RestClient, channelId: string, messageId: string, emoji: string): Res<"removeOwnReaction"> =>
  rest.request(ROUTES.removeOwnReaction, { params: { channel_id: channelId, message_id: messageId, emoji_name: emoji } });

/** Who reacted with one emoji. */
export const getReactions = (rest: RestClient, channelId: string, messageId: string, emoji: string, query: Q<"getReactions"> = {}): Res<"getReactions"> =>
  rest.request(ROUTES.getReactions, { params: { channel_id: channelId, message_id: messageId, emoji_name: emoji }, query });

/** Removes another user's reaction. */
export const removeReaction = (rest: RestClient, channelId: string, messageId: string, emoji: string, userId: string): Res<"removeReaction"> =>
  rest.request(ROUTES.removeReaction, { params: { channel_id: channelId, message_id: messageId, emoji_name: emoji, user_id: userId } });

/** Removes everyone's reactions with one emoji. */
export const removeEmojiReactions = (rest: RestClient, channelId: string, messageId: string, emoji: string): Res<"removeEmojiReactions"> =>
  rest.request(ROUTES.removeEmojiReactions, { params: { channel_id: channelId, message_id: messageId, emoji_name: emoji } });

export const removeAllReactions = (rest: RestClient, channelId: string, messageId: string): Res<"removeAllReactions"> =>
  rest.request(ROUTES.removeAllReactions, { params: { channel_id: channelId, message_id: messageId } });

/** Who voted for one answer of a poll (`answerId` from the message's `poll.answers`). */
export const getPollVoters = (rest: RestClient, channelId: string, messageId: string, answerId: number, query: Q<"getPollVoters"> = {}): Res<"getPollVoters"> =>
  rest.request(ROUTES.getPollVoters, { params: { channel_id: channelId, message_id: messageId, answer_id: String(answerId) }, query });

/** Ends one of the bot's own polls now. */
export const endPoll = (rest: RestClient, channelId: string, messageId: string): Res<"endPoll"> =>
  rest.request(ROUTES.endPoll, { params: { channel_id: channelId, message_id: messageId } });

export const getPins = (rest: RestClient, channelId: string, query: Q<"getPins"> = {}): Res<"getPins"> =>
  rest.request(ROUTES.getPins, { params: { channel_id: channelId }, query });

export const pinMessage = (rest: RestClient, channelId: string, messageId: string, audit: Audit = {}): Res<"pinMessage"> =>
  rest.request(ROUTES.pinMessage, { params: { channel_id: channelId, message_id: messageId }, ...audit });

export const unpinMessage = (rest: RestClient, channelId: string, messageId: string, audit: Audit = {}): Res<"unpinMessage"> =>
  rest.request(ROUTES.unpinMessage, { params: { channel_id: channelId, message_id: messageId }, ...audit });

// ---- Guilds --------------------------------------------------------------------------------

export const getGuild = (rest: RestClient, guildId: string, query: Q<"getGuild"> = {}): Res<"getGuild"> => rest.request(ROUTES.getGuild, { params: { guild_id: guildId }, query });

export const modifyGuild = (rest: RestClient, guildId: string, body: Body<"modifyGuild">, audit: Audit = {}): Res<"modifyGuild"> =>
  rest.request(ROUTES.modifyGuild, { params: { guild_id: guildId }, body, ...audit });

export const getGuildChannels = (rest: RestClient, guildId: string): List<"getGuildChannels"> => listOf(rest.request(ROUTES.getGuildChannels, { params: { guild_id: guildId } }));

export const createGuildChannel = (rest: RestClient, guildId: string, body: WithPermissions<Body<"createGuildChannel">>, audit: Audit = {}): Res<"createGuildChannel"> =>
  rest.request(ROUTES.createGuildChannel, { params: { guild_id: guildId }, body: body as Body<"createGuildChannel">, ...audit });

/** The guild's audit log. Needs View Audit Log. */
export const getAuditLog = (rest: RestClient, guildId: string, query: Q<"getAuditLog"> = {}): Res<"getAuditLog"> =>
  rest.request(ROUTES.getAuditLog, { params: { guild_id: guildId }, query });

// ---- Invites ------------------------------------------------------------------------------------

/** Creates an invite to a channel: by default for a day, with unlimited uses. */
export const createInvite = (rest: RestClient, channelId: string, body: Schema<"CreateGuildInviteRequest"> = {}, audit: Audit = {}): Res<"createInvite"> =>
  rest.request(ROUTES.createInvite, { params: { channel_id: channelId }, body, ...audit });

export const getInvite = (rest: RestClient, code: string, query: Q<"getInvite"> = {}): Res<"getInvite"> => rest.request(ROUTES.getInvite, { params: { code }, query });

export const deleteInvite = (rest: RestClient, code: string, audit: Audit = {}): Res<"deleteInvite"> => rest.request(ROUTES.deleteInvite, { params: { code }, ...audit });

export const getChannelInvites = (rest: RestClient, channelId: string): List<"getChannelInvites"> =>
  listOf(rest.request(ROUTES.getChannelInvites, { params: { channel_id: channelId } }));

export const getGuildInvites = (rest: RestClient, guildId: string): List<"getGuildInvites"> => listOf(rest.request(ROUTES.getGuildInvites, { params: { guild_id: guildId } }));

// ---- Emojis -------------------------------------------------------------------------------------

export const getGuildEmojis = (rest: RestClient, guildId: string): List<"getGuildEmojis"> => listOf(rest.request(ROUTES.getGuildEmojis, { params: { guild_id: guildId } }));

export const getGuildEmoji = (rest: RestClient, guildId: string, emojiId: string): Res<"getGuildEmoji"> =>
  rest.request(ROUTES.getGuildEmoji, { params: { guild_id: guildId, emoji_id: emojiId } });

/** `image`: a data URI, `data:image/png;base64,..`, of at most 256 KiB. */
export const createGuildEmoji = (rest: RestClient, guildId: string, body: Body<"createGuildEmoji">, audit: Audit = {}): Res<"createGuildEmoji"> =>
  rest.request(ROUTES.createGuildEmoji, { params: { guild_id: guildId }, body, ...audit });

export const modifyGuildEmoji = (rest: RestClient, guildId: string, emojiId: string, body: Body<"modifyGuildEmoji">, audit: Audit = {}): Res<"modifyGuildEmoji"> =>
  rest.request(ROUTES.modifyGuildEmoji, { params: { guild_id: guildId, emoji_id: emojiId }, body, ...audit });

export const deleteGuildEmoji = (rest: RestClient, guildId: string, emojiId: string, audit: Audit = {}): Res<"deleteGuildEmoji"> =>
  rest.request(ROUTES.deleteGuildEmoji, { params: { guild_id: guildId, emoji_id: emojiId }, ...audit });

/** The bot's own emojis, usable in every guild, as `items`. */
export const getApplicationEmojis = (rest: RestClient, applicationId: string): Res<"getApplicationEmojis"> =>
  rest.request(ROUTES.getApplicationEmojis, { params: { application_id: applicationId } });

export const getApplicationEmoji = (rest: RestClient, applicationId: string, emojiId: string): Res<"getApplicationEmoji"> =>
  rest.request(ROUTES.getApplicationEmoji, { params: { application_id: applicationId, emoji_id: emojiId } });

/** `image`: a data URI, `data:image/png;base64,..`, of at most 256 KiB. */
export const createApplicationEmoji = (rest: RestClient, applicationId: string, body: Body<"createApplicationEmoji">): Res<"createApplicationEmoji"> =>
  rest.request(ROUTES.createApplicationEmoji, { params: { application_id: applicationId }, body });

export const modifyApplicationEmoji = (rest: RestClient, applicationId: string, emojiId: string, body: Body<"modifyApplicationEmoji">): Res<"modifyApplicationEmoji"> =>
  rest.request(ROUTES.modifyApplicationEmoji, { params: { application_id: applicationId, emoji_id: emojiId }, body });

export const deleteApplicationEmoji = (rest: RestClient, applicationId: string, emojiId: string): Res<"deleteApplicationEmoji"> =>
  rest.request(ROUTES.deleteApplicationEmoji, { params: { application_id: applicationId, emoji_id: emojiId } });

// ---- Scheduled events ---------------------------------------------------------------------------

export const getScheduledEvents = (rest: RestClient, guildId: string, query: Q<"getScheduledEvents"> = {}): List<"getScheduledEvents"> =>
  listOf(rest.request(ROUTES.getScheduledEvents, { params: { guild_id: guildId }, query }));

export const getScheduledEvent = (rest: RestClient, guildId: string, eventId: string, query: Q<"getScheduledEvent"> = {}): Res<"getScheduledEvent"> =>
  rest.request(ROUTES.getScheduledEvent, { params: { guild_id: guildId, guild_scheduled_event_id: eventId }, query });

export const createScheduledEvent = (rest: RestClient, guildId: string, body: Body<"createScheduledEvent">, audit: Audit = {}): Res<"createScheduledEvent"> =>
  rest.request(ROUTES.createScheduledEvent, { params: { guild_id: guildId }, body, ...audit });

export const modifyScheduledEvent = (rest: RestClient, guildId: string, eventId: string, body: Body<"modifyScheduledEvent">, audit: Audit = {}): Res<"modifyScheduledEvent"> =>
  rest.request(ROUTES.modifyScheduledEvent, { params: { guild_id: guildId, guild_scheduled_event_id: eventId }, body, ...audit });

export const deleteScheduledEvent = (rest: RestClient, guildId: string, eventId: string): Res<"deleteScheduledEvent"> =>
  rest.request(ROUTES.deleteScheduledEvent, { params: { guild_id: guildId, guild_scheduled_event_id: eventId } });

/** Who is interested in an event. */
export const getScheduledEventUsers = (rest: RestClient, guildId: string, eventId: string, query: Q<"getScheduledEventUsers"> = {}): List<"getScheduledEventUsers"> =>
  listOf(rest.request(ROUTES.getScheduledEventUsers, { params: { guild_id: guildId, guild_scheduled_event_id: eventId }, query }));

// ---- Members -------------------------------------------------------------------------------

export const getMember = (rest: RestClient, guildId: string, userId: string): Res<"getMember"> =>
  rest.request(ROUTES.getMember, { params: { guild_id: guildId, user_id: userId } });

export const listMembers = (rest: RestClient, guildId: string, query: Q<"listMembers"> = {}): Res<"listMembers"> =>
  rest.request(ROUTES.listMembers, { params: { guild_id: guildId }, query });

export const searchMembers = (rest: RestClient, guildId: string, query: Q<"searchMembers">): Res<"searchMembers"> =>
  rest.request(ROUTES.searchMembers, { params: { guild_id: guildId }, query });

export const modifyMember = (rest: RestClient, guildId: string, userId: string, body: Body<"modifyMember">, audit: Audit = {}): Res<"modifyMember"> =>
  rest.request(ROUTES.modifyMember, { params: { guild_id: guildId, user_id: userId }, body, ...audit });

export const modifyCurrentMember = (rest: RestClient, guildId: string, body: Body<"modifyCurrentMember">, audit: Audit = {}): Res<"modifyCurrentMember"> =>
  rest.request(ROUTES.modifyCurrentMember, { params: { guild_id: guildId }, body, ...audit });

export const addMemberRole = (rest: RestClient, guildId: string, userId: string, roleId: string, audit: Audit = {}): Res<"addMemberRole"> =>
  rest.request(ROUTES.addMemberRole, { params: { guild_id: guildId, user_id: userId, role_id: roleId }, ...audit });

export const removeMemberRole = (rest: RestClient, guildId: string, userId: string, roleId: string, audit: Audit = {}): Res<"removeMemberRole"> =>
  rest.request(ROUTES.removeMemberRole, { params: { guild_id: guildId, user_id: userId, role_id: roleId }, ...audit });

export const kickMember = (rest: RestClient, guildId: string, userId: string, audit: Audit = {}): Res<"kickMember"> =>
  rest.request(ROUTES.kickMember, { params: { guild_id: guildId, user_id: userId }, ...audit });

export const banMember = (rest: RestClient, guildId: string, userId: string, body: Body<"banMember"> = {}, audit: Audit = {}): Res<"banMember"> =>
  rest.request(ROUTES.banMember, { params: { guild_id: guildId, user_id: userId }, body, ...audit });

export const unbanMember = (rest: RestClient, guildId: string, userId: string, audit: Audit = {}): Res<"unbanMember"> =>
  rest.request(ROUTES.unbanMember, { params: { guild_id: guildId, user_id: userId }, ...audit });

export const getBans = (rest: RestClient, guildId: string, query: Q<"getBans"> = {}): List<"getBans"> =>
  listOf(rest.request(ROUTES.getBans, { params: { guild_id: guildId }, query }));

/** A user's ban; throws a 404 `DiscordApiError` when they are not banned. */
export const getBan = (rest: RestClient, guildId: string, userId: string): Res<"getBan"> => rest.request(ROUTES.getBan, { params: { guild_id: guildId, user_id: userId } });

/** Bans up to 200 users at once. The answer lists the `banned_users` and the `failed_users`. */
export const bulkBanMembers = (
  rest: RestClient,
  guildId: string,
  userIds: string[],
  body: Omit<Body<"bulkBanMembers">, "user_ids"> = {},
  audit: Audit = {},
): Res<"bulkBanMembers"> => rest.request(ROUTES.bulkBanMembers, { params: { guild_id: guildId }, body: { ...body, user_ids: userIds }, ...audit });

// ---- Roles ---------------------------------------------------------------------------------

export const getRoles = (rest: RestClient, guildId: string): Res<"getRoles"> => rest.request(ROUTES.getRoles, { params: { guild_id: guildId } });

export const getRole = (rest: RestClient, guildId: string, roleId: string): Res<"getRole"> => rest.request(ROUTES.getRole, { params: { guild_id: guildId, role_id: roleId } });

export const createRole = (rest: RestClient, guildId: string, body: WithPermissions<Body<"createRole">>, audit: Audit = {}): Res<"createRole"> =>
  rest.request(ROUTES.createRole, { params: { guild_id: guildId }, body: body as Body<"createRole">, ...audit });

export const modifyRole = (rest: RestClient, guildId: string, roleId: string, body: WithPermissions<Body<"modifyRole">>, audit: Audit = {}): Res<"modifyRole"> =>
  rest.request(ROUTES.modifyRole, { params: { guild_id: guildId, role_id: roleId }, body: body as Body<"modifyRole">, ...audit });

export const deleteRole = (rest: RestClient, guildId: string, roleId: string, audit: Audit = {}): Res<"deleteRole"> =>
  rest.request(ROUTES.deleteRole, { params: { guild_id: guildId, role_id: roleId }, ...audit });

// ---- Webhooks ------------------------------------------------------------------------------

export const createWebhook = (rest: RestClient, channelId: string, body: Body<"createWebhook">, audit: Audit = {}): Res<"createWebhook"> =>
  rest.request(ROUTES.createWebhook, { params: { channel_id: channelId }, body, ...audit });

export const getChannelWebhooks = (rest: RestClient, channelId: string): List<"getChannelWebhooks"> =>
  listOf(rest.request(ROUTES.getChannelWebhooks, { params: { channel_id: channelId } }));

export const getGuildWebhooks = (rest: RestClient, guildId: string): List<"getGuildWebhooks"> => listOf(rest.request(ROUTES.getGuildWebhooks, { params: { guild_id: guildId } }));

export const getWebhook = (rest: RestClient, webhookId: string): Res<"getWebhook"> => rest.request(ROUTES.getWebhook, { params: { webhook_id: webhookId } });

export const modifyWebhook = (rest: RestClient, webhookId: string, body: Body<"modifyWebhook">, audit: Audit = {}): Res<"modifyWebhook"> =>
  rest.request(ROUTES.modifyWebhook, { params: { webhook_id: webhookId }, body, ...audit });

export const deleteWebhook = (rest: RestClient, webhookId: string, audit: Audit = {}): Res<"deleteWebhook"> =>
  rest.request(ROUTES.deleteWebhook, { params: { webhook_id: webhookId }, ...audit });

/**
 * Sends through a webhook (by its token; needs no bot token). Waits for the message, which it
 * returns. `fields` go beside a View or text: `{ username, avatar_url }` change who it is from.
 */
export async function executeWebhook(
  rest: RestClient,
  webhookId: string,
  token: string,
  message: MessageInput<Body<"executeWebhook">>,
  query: Q<"executeWebhook"> = {},
  fields: MessageFields<Body<"executeWebhook">> = {},
): Res<"executeWebhook"> {
  const { body, files } = await renderWith(rest, message, fields);
  const withComponents = body.components !== undefined ? { with_components: true } : {};
  return rest.request(ROUTES.executeWebhook, { params: { webhook_id: webhookId, webhook_token: token }, query: { wait: true, ...withComponents, ...query }, body, files });
}

// ---- The application -----------------------------------------------------------------------

/** The bot's own application. */
export const getCurrentApplication = (rest: RestClient): Res<"getCurrentApplication"> => rest.request(ROUTES.getCurrentApplication);

/** Edits the bot's application, e.g. its `interactions_endpoint_url` (Discord PINGs a new URL before accepting it). */
export const editCurrentApplication = (rest: RestClient, body: Body<"editCurrentApplication">): Res<"editCurrentApplication"> =>
  rest.request(ROUTES.editCurrentApplication, { body });

// ---- Monetization -------------------------------------------------------------------------------

/** What users and guilds have bought, or been given: filter by `user_id`, `guild_id` or `sku_ids`. */
export const getEntitlements = (rest: RestClient, applicationId: string, query: Q<"getEntitlements"> = {}): Res<"getEntitlements"> =>
  rest.request(ROUTES.getEntitlements, { params: { application_id: applicationId }, query });

export const getEntitlement = (rest: RestClient, applicationId: string, entitlementId: string): Res<"getEntitlement"> =>
  rest.request(ROUTES.getEntitlement, { params: { application_id: applicationId, entitlement_id: entitlementId } });

/** Marks a one-time purchase as used. */
export const consumeEntitlement = (rest: RestClient, applicationId: string, entitlementId: string): Res<"consumeEntitlement"> =>
  rest.request(ROUTES.consumeEntitlement, { params: { application_id: applicationId, entitlement_id: entitlementId } });

/** Gives a user or guild a subscription, to test with. */
export const createTestEntitlement = (rest: RestClient, applicationId: string, body: Body<"createTestEntitlement">): Res<"createTestEntitlement"> =>
  rest.request(ROUTES.createTestEntitlement, { params: { application_id: applicationId }, body });

export const deleteTestEntitlement = (rest: RestClient, applicationId: string, entitlementId: string): Res<"deleteTestEntitlement"> =>
  rest.request(ROUTES.deleteTestEntitlement, { params: { application_id: applicationId, entitlement_id: entitlementId } });

/** A SKU's subscriptions; with a bot token, `user_id` is required. */
export const getSkuSubscriptions = (rest: RestClient, skuId: string, query: Q<"getSkuSubscriptions"> = {}): Res<"getSkuSubscriptions"> =>
  rest.request(ROUTES.getSkuSubscriptions, { params: { sku_id: skuId }, query });

export const getSkuSubscription = (rest: RestClient, skuId: string, subscriptionId: string, query: Q<"getSkuSubscription"> = {}): Res<"getSkuSubscription"> =>
  rest.request(ROUTES.getSkuSubscription, { params: { sku_id: skuId, subscription_id: subscriptionId }, query });

// ---- Application Commands ------------------------------------------------------------------

/** The Command Definitions Discord stores globally. */
export const getGlobalCommands = (rest: RestClient, applicationId: string, query: Q<"getGlobalCommands"> = {}): List<"getGlobalCommands"> =>
  listOf(rest.request(ROUTES.getGlobalCommands, { params: { application_id: applicationId }, query }));

/** Replaces every global Command Definition with `commands`, creating, updating and deleting in one request. */
export const bulkOverwriteGlobalCommands = (rest: RestClient, applicationId: string, commands: Body<"bulkOverwriteGlobalCommands">): List<"bulkOverwriteGlobalCommands"> =>
  listOf(rest.request(ROUTES.bulkOverwriteGlobalCommands, { params: { application_id: applicationId }, body: commands }));

export const getGuildCommands = (rest: RestClient, applicationId: string, guildId: string, query: Q<"getGuildCommands"> = {}): List<"getGuildCommands"> =>
  listOf(rest.request(ROUTES.getGuildCommands, { params: { application_id: applicationId, guild_id: guildId }, query }));

/** Replaces every Command Definition in one guild with `commands`. */
export const bulkOverwriteGuildCommands = (
  rest: RestClient,
  applicationId: string,
  guildId: string,
  commands: Body<"bulkOverwriteGuildCommands">,
): List<"bulkOverwriteGuildCommands"> => listOf(rest.request(ROUTES.bulkOverwriteGuildCommands, { params: { application_id: applicationId, guild_id: guildId }, body: commands }));

// ---- Users ---------------------------------------------------------------------------------

export const getCurrentUser = (rest: RestClient): Res<"getCurrentUser"> => rest.request(ROUTES.getCurrentUser);

/** Changes the bot's username, avatar or banner. */
export const modifyCurrentUser = (rest: RestClient, body: Body<"modifyCurrentUser">): Res<"modifyCurrentUser"> => rest.request(ROUTES.modifyCurrentUser, { body });

/** The guilds the bot is in, 200 at a time: page with `after`. */
export const getCurrentUserGuilds = (rest: RestClient, query: Q<"getCurrentUserGuilds"> = {}): List<"getCurrentUserGuilds"> =>
  listOf(rest.request(ROUTES.getCurrentUserGuilds, { query }));

export const leaveGuild = (rest: RestClient, guildId: string): Res<"leaveGuild"> => rest.request(ROUTES.leaveGuild, { params: { guild_id: guildId } });

export const getUser = (rest: RestClient, userId: string): Res<"getUser"> => rest.request(ROUTES.getUser, { params: { user_id: userId } });
