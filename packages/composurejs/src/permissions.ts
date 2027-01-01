// Discord's permission flags, restated as bigints: core imports discord-api-types for types only
// (ADR 0003). Used with `c.can(..)`, `c.appCan(..)` and a Command's `defaultMemberPermissions`.

// Plain literals, not `1n << 5n`: esbuild does not fold a bigint shift, so it would keep the table
// in every bot, used or not. test/permissions.test.ts checks them against discord-api-types.
const FLAGS = {
  CreateInstantInvite: 1n,
  KickMembers: 2n,
  BanMembers: 4n,
  Administrator: 8n,
  ManageChannels: 16n,
  ManageGuild: 32n,
  AddReactions: 64n,
  ViewAuditLog: 128n,
  PrioritySpeaker: 256n,
  Stream: 512n,
  ViewChannel: 1024n,
  SendMessages: 2048n,
  SendTTSMessages: 4096n,
  ManageMessages: 8192n,
  EmbedLinks: 16384n,
  AttachFiles: 32768n,
  ReadMessageHistory: 65536n,
  MentionEveryone: 131072n,
  UseExternalEmojis: 262144n,
  ViewGuildInsights: 524288n,
  Connect: 1048576n,
  Speak: 2097152n,
  MuteMembers: 4194304n,
  DeafenMembers: 8388608n,
  MoveMembers: 16777216n,
  UseVAD: 33554432n,
  ChangeNickname: 67108864n,
  ManageNicknames: 134217728n,
  ManageRoles: 268435456n,
  ManageWebhooks: 536870912n,
  ManageGuildExpressions: 1073741824n,
  UseApplicationCommands: 2147483648n,
  RequestToSpeak: 4294967296n,
  ManageEvents: 8589934592n,
  ManageThreads: 17179869184n,
  CreatePublicThreads: 34359738368n,
  CreatePrivateThreads: 68719476736n,
  UseExternalStickers: 137438953472n,
  SendMessagesInThreads: 274877906944n,
  UseEmbeddedActivities: 549755813888n,
  ModerateMembers: 1099511627776n,
  ViewCreatorMonetizationAnalytics: 2199023255552n,
  UseSoundboard: 4398046511104n,
  CreateGuildExpressions: 8796093022208n,
  CreateEvents: 17592186044416n,
  UseExternalSounds: 35184372088832n,
  SendVoiceMessages: 70368744177664n,
  SetVoiceChannelStatus: 281474976710656n,
  SendPolls: 562949953421312n,
  UseExternalApps: 1125899906842624n,
  PinMessages: 2251799813685248n,
  BypassSlowmode: 4503599627370496n,
};

/** Permission flags: `c.can(Permission.BanMembers)`, `defaultMemberPermissions: Permission.ManageGuild`. */
export const Permission: Readonly<typeof FLAGS> = FLAGS;

/** Administrator, which has every permission; a literal so that `c.can` does not keep the whole table in a bundle. */
const ADMINISTRATOR = 8n;

/** Whether the permission set `held` (Discord's decimal string) has every flag in `wanted`; Administrator has them all. */
export function hasPermissions(held: string | undefined, wanted: readonly bigint[]): boolean {
  if (held === undefined || !/^\d+$/.test(held)) return false;
  const bits = BigInt(held);
  if ((bits & ADMINISTRATOR) !== 0n) return true;
  return wanted.every((flag) => (bits & flag) === flag);
}
