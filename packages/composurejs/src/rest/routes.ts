// Every Endpoint's route (ADR 0006), copied from Discord's OpenAPI spec and checked against it by
// test/rest-spec.test.ts. One constant each, marked pure, so a bundle keeps only the routes of the
// Endpoints it calls: one object holding them all would be kept whole. Import this module as a
// namespace (`import * as ROUTES`), which bundlers see through.
import { route } from "./client.ts";

// Channels
export const getChannel = /* @__PURE__ */ route("GET", "/channels/{channel_id}", "get_channel");
export const modifyChannel = /* @__PURE__ */ route("PATCH", "/channels/{channel_id}", "update_channel");
export const deleteChannel = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}", "delete_channel");
export const triggerTyping = /* @__PURE__ */ route("POST", "/channels/{channel_id}/typing", "trigger_typing_indicator");
export const createDM = /* @__PURE__ */ route("POST", "/users/@me/channels", "create_dm");

// Permission overwrites
export const editChannelPermissions = /* @__PURE__ */ route("PUT", "/channels/{channel_id}/permissions/{overwrite_id}", "set_channel_permission_overwrite");
export const deleteChannelPermission = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/permissions/{overwrite_id}", "delete_channel_permission_overwrite");

// Threads
export const createThread = /* @__PURE__ */ route("POST", "/channels/{channel_id}/threads", "create_thread");
export const createThreadFromMessage = /* @__PURE__ */ route("POST", "/channels/{channel_id}/messages/{message_id}/threads", "create_thread_from_message");
export const joinThread = /* @__PURE__ */ route("PUT", "/channels/{channel_id}/thread-members/@me", "join_thread");
export const leaveThread = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/thread-members/@me", "leave_thread");
export const addThreadMember = /* @__PURE__ */ route("PUT", "/channels/{channel_id}/thread-members/{user_id}", "add_thread_member");
export const removeThreadMember = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/thread-members/{user_id}", "delete_thread_member");
export const getThreadMember = /* @__PURE__ */ route("GET", "/channels/{channel_id}/thread-members/{user_id}", "get_thread_member");
export const listThreadMembers = /* @__PURE__ */ route("GET", "/channels/{channel_id}/thread-members", "list_thread_members");
export const getActiveThreads = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/threads/active", "get_active_guild_threads");
export const getPublicArchivedThreads = /* @__PURE__ */ route("GET", "/channels/{channel_id}/threads/archived/public", "list_public_archived_threads");
export const getPrivateArchivedThreads = /* @__PURE__ */ route("GET", "/channels/{channel_id}/threads/archived/private", "list_private_archived_threads");
export const getJoinedPrivateArchivedThreads = /* @__PURE__ */ route("GET", "/channels/{channel_id}/users/@me/threads/archived/private", "list_my_private_archived_threads");

// Messages
export const getMessages = /* @__PURE__ */ route("GET", "/channels/{channel_id}/messages", "list_messages");
export const getMessage = /* @__PURE__ */ route("GET", "/channels/{channel_id}/messages/{message_id}", "get_message");
export const createMessage = /* @__PURE__ */ route("POST", "/channels/{channel_id}/messages", "create_message");
export const editMessage = /* @__PURE__ */ route("PATCH", "/channels/{channel_id}/messages/{message_id}", "update_message");
export const deleteMessage = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/messages/{message_id}", "delete_message");
export const bulkDeleteMessages = /* @__PURE__ */ route("POST", "/channels/{channel_id}/messages/bulk-delete", "bulk_delete_messages");
export const crosspostMessage = /* @__PURE__ */ route("POST", "/channels/{channel_id}/messages/{message_id}/crosspost", "crosspost_message");
export const addReaction = /* @__PURE__ */ route("PUT", "/channels/{channel_id}/messages/{message_id}/reactions/{emoji_name}/@me", "add_my_message_reaction");
export const removeOwnReaction = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/messages/{message_id}/reactions/{emoji_name}/@me", "delete_my_message_reaction");
export const getReactions = /* @__PURE__ */ route("GET", "/channels/{channel_id}/messages/{message_id}/reactions/{emoji_name}", "list_message_reactions_by_emoji");
export const removeReaction = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/messages/{message_id}/reactions/{emoji_name}/{user_id}", "delete_user_message_reaction");
export const removeEmojiReactions = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/messages/{message_id}/reactions/{emoji_name}", "delete_all_message_reactions_by_emoji");
export const removeAllReactions = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/messages/{message_id}/reactions", "delete_all_message_reactions");
export const getPollVoters = /* @__PURE__ */ route("GET", "/channels/{channel_id}/polls/{message_id}/answers/{answer_id}", "get_answer_voters");
export const endPoll = /* @__PURE__ */ route("POST", "/channels/{channel_id}/polls/{message_id}/expire", "poll_expire");
export const getPins = /* @__PURE__ */ route("GET", "/channels/{channel_id}/messages/pins", "list_pins");
export const pinMessage = /* @__PURE__ */ route("PUT", "/channels/{channel_id}/messages/pins/{message_id}", "create_pin");
export const unpinMessage = /* @__PURE__ */ route("DELETE", "/channels/{channel_id}/messages/pins/{message_id}", "delete_pin");

// Guilds
export const getGuild = /* @__PURE__ */ route("GET", "/guilds/{guild_id}", "get_guild");
export const modifyGuild = /* @__PURE__ */ route("PATCH", "/guilds/{guild_id}", "update_guild");
export const getGuildChannels = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/channels", "list_guild_channels");
export const createGuildChannel = /* @__PURE__ */ route("POST", "/guilds/{guild_id}/channels", "create_guild_channel");
export const getAuditLog = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/audit-logs", "list_guild_audit_log_entries");

// Invites
export const createInvite = /* @__PURE__ */ route("POST", "/channels/{channel_id}/invites", "create_channel_invite");
export const getInvite = /* @__PURE__ */ route("GET", "/invites/{code}", "invite_resolve");
export const deleteInvite = /* @__PURE__ */ route("DELETE", "/invites/{code}", "invite_revoke");
export const getChannelInvites = /* @__PURE__ */ route("GET", "/channels/{channel_id}/invites", "list_channel_invites");
export const getGuildInvites = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/invites", "list_guild_invites");

// Emojis
export const getGuildEmojis = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/emojis", "list_guild_emojis");
export const getGuildEmoji = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/emojis/{emoji_id}", "get_guild_emoji");
export const createGuildEmoji = /* @__PURE__ */ route("POST", "/guilds/{guild_id}/emojis", "create_guild_emoji");
export const modifyGuildEmoji = /* @__PURE__ */ route("PATCH", "/guilds/{guild_id}/emojis/{emoji_id}", "update_guild_emoji");
export const deleteGuildEmoji = /* @__PURE__ */ route("DELETE", "/guilds/{guild_id}/emojis/{emoji_id}", "delete_guild_emoji");
export const getApplicationEmojis = /* @__PURE__ */ route("GET", "/applications/{application_id}/emojis", "list_application_emojis");
export const getApplicationEmoji = /* @__PURE__ */ route("GET", "/applications/{application_id}/emojis/{emoji_id}", "get_application_emoji");
export const createApplicationEmoji = /* @__PURE__ */ route("POST", "/applications/{application_id}/emojis", "create_application_emoji");
export const modifyApplicationEmoji = /* @__PURE__ */ route("PATCH", "/applications/{application_id}/emojis/{emoji_id}", "update_application_emoji");
export const deleteApplicationEmoji = /* @__PURE__ */ route("DELETE", "/applications/{application_id}/emojis/{emoji_id}", "delete_application_emoji");

// Scheduled events
export const getScheduledEvents = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/scheduled-events", "list_guild_scheduled_events");
export const getScheduledEvent = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/scheduled-events/{guild_scheduled_event_id}", "get_guild_scheduled_event");
export const createScheduledEvent = /* @__PURE__ */ route("POST", "/guilds/{guild_id}/scheduled-events", "create_guild_scheduled_event");
export const modifyScheduledEvent = /* @__PURE__ */ route("PATCH", "/guilds/{guild_id}/scheduled-events/{guild_scheduled_event_id}", "update_guild_scheduled_event");
export const deleteScheduledEvent = /* @__PURE__ */ route("DELETE", "/guilds/{guild_id}/scheduled-events/{guild_scheduled_event_id}", "delete_guild_scheduled_event");
export const getScheduledEventUsers = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/scheduled-events/{guild_scheduled_event_id}/users", "list_guild_scheduled_event_users");

// Members
export const getMember = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/members/{user_id}", "get_guild_member");
export const listMembers = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/members", "list_guild_members");
export const searchMembers = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/members/search", "search_guild_members");
export const modifyMember = /* @__PURE__ */ route("PATCH", "/guilds/{guild_id}/members/{user_id}", "update_guild_member");
export const modifyCurrentMember = /* @__PURE__ */ route("PATCH", "/guilds/{guild_id}/members/@me", "update_my_guild_member");
export const addMemberRole = /* @__PURE__ */ route("PUT", "/guilds/{guild_id}/members/{user_id}/roles/{role_id}", "add_guild_member_role");
export const removeMemberRole = /* @__PURE__ */ route("DELETE", "/guilds/{guild_id}/members/{user_id}/roles/{role_id}", "delete_guild_member_role");
export const kickMember = /* @__PURE__ */ route("DELETE", "/guilds/{guild_id}/members/{user_id}", "delete_guild_member");
export const banMember = /* @__PURE__ */ route("PUT", "/guilds/{guild_id}/bans/{user_id}", "ban_user_from_guild");
export const unbanMember = /* @__PURE__ */ route("DELETE", "/guilds/{guild_id}/bans/{user_id}", "unban_user_from_guild");
export const getBans = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/bans", "list_guild_bans");
export const getBan = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/bans/{user_id}", "get_guild_ban");
export const bulkBanMembers = /* @__PURE__ */ route("POST", "/guilds/{guild_id}/bulk-ban", "bulk_ban_users_from_guild");

// Roles
export const getRoles = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/roles", "list_guild_roles");
export const getRole = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/roles/{role_id}", "get_guild_role");
export const createRole = /* @__PURE__ */ route("POST", "/guilds/{guild_id}/roles", "create_guild_role");
export const modifyRole = /* @__PURE__ */ route("PATCH", "/guilds/{guild_id}/roles/{role_id}", "update_guild_role");
export const deleteRole = /* @__PURE__ */ route("DELETE", "/guilds/{guild_id}/roles/{role_id}", "delete_guild_role");

// Webhooks
export const createWebhook = /* @__PURE__ */ route("POST", "/channels/{channel_id}/webhooks", "create_webhook");
export const getChannelWebhooks = /* @__PURE__ */ route("GET", "/channels/{channel_id}/webhooks", "list_channel_webhooks");
export const getGuildWebhooks = /* @__PURE__ */ route("GET", "/guilds/{guild_id}/webhooks", "get_guild_webhooks");
export const getWebhook = /* @__PURE__ */ route("GET", "/webhooks/{webhook_id}", "get_webhook");
export const modifyWebhook = /* @__PURE__ */ route("PATCH", "/webhooks/{webhook_id}", "update_webhook");
export const deleteWebhook = /* @__PURE__ */ route("DELETE", "/webhooks/{webhook_id}", "delete_webhook");
export const executeWebhook = /* @__PURE__ */ route("POST", "/webhooks/{webhook_id}/{webhook_token}", "execute_webhook");

// The application
export const getCurrentApplication = /* @__PURE__ */ route("GET", "/applications/@me", "get_my_application");
export const editCurrentApplication = /* @__PURE__ */ route("PATCH", "/applications/@me", "update_my_application");

// Monetization
export const getEntitlements = /* @__PURE__ */ route("GET", "/applications/{application_id}/entitlements", "get_entitlements");
export const getEntitlement = /* @__PURE__ */ route("GET", "/applications/{application_id}/entitlements/{entitlement_id}", "get_entitlement");
export const consumeEntitlement = /* @__PURE__ */ route("POST", "/applications/{application_id}/entitlements/{entitlement_id}/consume", "consume_entitlement");
export const createTestEntitlement = /* @__PURE__ */ route("POST", "/applications/{application_id}/entitlements", "create_entitlement");
export const deleteTestEntitlement = /* @__PURE__ */ route("DELETE", "/applications/{application_id}/entitlements/{entitlement_id}", "delete_entitlement");
export const getSkuSubscriptions = /* @__PURE__ */ route("GET", "/skus/{sku_id}/subscriptions", "get_sku_subscriptions");
export const getSkuSubscription = /* @__PURE__ */ route("GET", "/skus/{sku_id}/subscriptions/{subscription_id}", "get_sku_subscription");

// Application Commands (Sync)
export const getGlobalCommands = /* @__PURE__ */ route("GET", "/applications/{application_id}/commands", "list_application_commands");
export const bulkOverwriteGlobalCommands = /* @__PURE__ */ route("PUT", "/applications/{application_id}/commands", "bulk_set_application_commands");
export const getGuildCommands = /* @__PURE__ */ route("GET", "/applications/{application_id}/guilds/{guild_id}/commands", "list_guild_application_commands");
export const bulkOverwriteGuildCommands = /* @__PURE__ */ route("PUT", "/applications/{application_id}/guilds/{guild_id}/commands", "bulk_set_guild_application_commands");

// Users
export const getCurrentUser = /* @__PURE__ */ route("GET", "/users/@me", "get_my_user");
export const modifyCurrentUser = /* @__PURE__ */ route("PATCH", "/users/@me", "update_my_user");
export const getCurrentUserGuilds = /* @__PURE__ */ route("GET", "/users/@me/guilds", "list_my_guilds");
export const leaveGuild = /* @__PURE__ */ route("DELETE", "/users/@me/guilds/{guild_id}", "leave_guild");
export const getUser = /* @__PURE__ */ route("GET", "/users/{user_id}", "get_user");

// Interaction Client
export const getOriginalResponse = /* @__PURE__ */ route("GET", "/webhooks/{webhook_id}/{webhook_token}/messages/@original", "get_original_webhook_message");
export const editOriginalResponse = /* @__PURE__ */ route("PATCH", "/webhooks/{webhook_id}/{webhook_token}/messages/@original", "update_original_webhook_message");
export const deleteOriginalResponse = /* @__PURE__ */ route("DELETE", "/webhooks/{webhook_id}/{webhook_token}/messages/@original", "delete_original_webhook_message");
export const getFollowup = /* @__PURE__ */ route("GET", "/webhooks/{webhook_id}/{webhook_token}/messages/{message_id}", "get_webhook_message");
export const editFollowup = /* @__PURE__ */ route("PATCH", "/webhooks/{webhook_id}/{webhook_token}/messages/{message_id}", "update_webhook_message");
export const deleteFollowup = /* @__PURE__ */ route("DELETE", "/webhooks/{webhook_id}/{webhook_token}/messages/{message_id}", "delete_webhook_message");
export const createInteractionResponse = /* @__PURE__ */ route("POST", "/interactions/{interaction_id}/{interaction_token}/callback", "create_interaction_response");
