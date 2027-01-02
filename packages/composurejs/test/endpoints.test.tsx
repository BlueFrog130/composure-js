// What the Endpoint functions add to a request: fields beside a View, permission sets, lists. Their
// paths are checked in rest-spec.test.ts. The `@ts-expect-error` lines are checked by `pnpm typecheck`.
import { describe, expect, test } from "vitest";
import { type Logger, Permission, Text } from "composurejs";
import {
  BotClient,
  createForumPost,
  createGuildChannel,
  createMessage,
  createRole,
  createThread,
  editChannelPermissions,
  editMessage,
  executeWebhook,
  getBans,
  getGuildEmojis,
  getMessages,
  getPollVoters,
  modifyChannel,
  route,
} from "composurejs/rest";
import { MockTransport } from "composurejs/testing";

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const setup = () => {
  const transport = new MockTransport();
  return { transport, bot: new BotClient("t", { transport: transport.fetch, logger: quiet }) };
};
const V2 = 1 << 15;

test("a ticket: a private channel, a thread, a reply, all without a raw request", async () => {
  const { transport, bot } = setup();
  await createGuildChannel(bot, "g", {
    name: "ticket-1",
    permission_overwrites: [
      { id: "g", type: 0, deny: Permission.ViewChannel },
      { id: "u", type: 1, allow: Permission.ViewChannel | Permission.SendMessages },
    ],
  });
  await editChannelPermissions(bot, "c", "mods", { type: 0, allow: Permission.ViewChannel }, { reason: "Ticket" });
  await createThread(bot, "c", { name: "Ticket 1", type: 12, invitable: false });
  await createMessage(bot, "c", <Text>On it</Text>, { message_reference: { message_id: "m" }, allowed_mentions: { parse: [] } });
  await modifyChannel(bot, "thread", { archived: true, locked: true });
  expect(transport.requests.map((r) => [r.method, r.path, r.json])).toEqual([
    [
      "POST",
      "/guilds/g/channels",
      {
        name: "ticket-1",
        permission_overwrites: [
          { id: "g", type: 0, deny: "1024" },
          { id: "u", type: 1, allow: "3072" },
        ],
      },
    ],
    ["PUT", "/channels/c/permissions/mods", { type: 0, allow: "1024" }],
    ["POST", "/channels/c/threads", { name: "Ticket 1", type: 12, invitable: false }],
    ["POST", "/channels/c/messages", { flags: V2, components: [{ type: 10, content: "On it" }], message_reference: { message_id: "m" }, allowed_mentions: { parse: [] } }],
    ["PATCH", "/channels/thread", { archived: true, locked: true }],
  ]);
  expect(transport.requests[1]!.headers.get("x-audit-log-reason")).toBe("Ticket");
});

test("fields beside a message: a webhook's name, flags added to the View's own", async () => {
  const { transport, bot } = setup();
  await executeWebhook(bot, "w", "tok", <Text>hi</Text>, { thread_id: "1" }, { username: "Releases", avatar_url: "https://example.com/a.png" });
  await createMessage(bot, "c", <Text>quiet</Text>, { flags: 1 << 12 });
  await createMessage(bot, "c", "text", { flags: 1 << 12 });
  await editMessage(bot, "c", "m", "x", { allowed_mentions: { parse: [] } });
  expect(transport.requests[0]).toMatchObject({
    path: "/webhooks/w/tok?wait=true&with_components=true&thread_id=1",
    json: { username: "Releases", avatar_url: "https://example.com/a.png", components: [{ type: 10 }] },
  });
  expect(transport.requests.slice(1).map((r) => r.json)).toEqual([
    { flags: V2 | (1 << 12), components: [{ type: 10, content: "quiet" }], allowed_mentions: { parse: ["users"] } },
    { content: "text", flags: 1 << 12, allowed_mentions: { parse: ["users"] } },
    { content: "x", allowed_mentions: { parse: [] } },
  ]);
});

test("a forum post's first message takes a View", async () => {
  const { transport, bot } = setup();
  await createForumPost(bot, "f", { name: "Bug", applied_tags: ["1"], message: <Text>It broke</Text> });
  expect(transport.requests[0]).toMatchObject({
    path: "/channels/f/threads",
    json: { name: "Bug", applied_tags: ["1"], message: { flags: V2, components: [{ type: 10, content: "It broke" }] } },
  });
});

test("lists are never null; bigint permissions are sent as strings", async () => {
  const { transport, bot } = setup();
  transport.reply(200, null).reply(200, null).reply(200, null);
  expect(await getMessages(bot, "c")).toEqual([]);
  expect(await getGuildEmojis(bot, "g")).toEqual([]);
  expect((await getBans(bot, "g")).length).toBe(0);
  await createRole(bot, "g", { name: "Mods", permissions: Permission.BanMembers | Permission.KickMembers });
  expect(transport.requests[3]!.json).toEqual({ name: "Mods", permissions: "6" });
});

test("list queries repeat their name; numbers in paths", async () => {
  const { transport, bot } = setup();
  await bot.request(route("GET", "/guilds/{guild_id}/prune", "preview_prune_guild"), { params: { guild_id: "g" }, query: { days: 7, include_roles: ["1", "2"] } });
  await getPollVoters(bot, "c", "m", 1, { limit: 5 });
  expect(transport.requests.map((r) => r.path)).toEqual(["/guilds/g/prune?days=7&include_roles=1&include_roles=2", "/channels/c/polls/m/answers/1?limit=5"]);
});

describe("route() is typed from the spec", () => {
  test("method, path, parameters, query and body", () => {
    const { bot } = setup();
    const emojis = route("GET", "/guilds/{guild_id}/emojis", "list_guild_emojis");
    const create = route("POST", "/guilds/{guild_id}/emojis", "create_guild_emoji");
    const me = route("GET", "/users/@me", "get_my_user");
    const typesOnly = () => {
      // @ts-expect-error the path of this operation is /guilds/{guild_id}/emojis
      route("GET", "/guilds/{id}/emojis", "list_guild_emojis");
      // @ts-expect-error and its method GET
      route("POST", "/guilds/{guild_id}/emojis", "list_guild_emojis");
      // @ts-expect-error there is no such operation
      route("GET", "/guilds/{guild_id}/emojis", "list_emojis");
      // @ts-expect-error params are required
      void bot.request(emojis);
      // @ts-expect-error the parameter is guild_id
      void bot.request(emojis, { params: { id: "1" } });
      // @ts-expect-error a GET takes no body
      void bot.request(emojis, { params: { guild_id: "1" }, body: {} });
      // @ts-expect-error image is required
      void bot.request(create, { params: { guild_id: "1" }, body: { name: "x" } });
      // @ts-expect-error this path has no parameters
      void bot.request(me, { params: { guild_id: "1" } });
      // @ts-expect-error a View writes its own components
      void createMessage(bot, "1", <Text>x</Text>, { components: [] });
      void bot.request(me);
      void bot.request(create, { params: { guild_id: "1" }, body: { name: "x", image: "data:," }, reason: "New" });
    };
    expect(typesOnly).toBeTypeOf("function");
    expect(emojis).toEqual({ method: "GET", path: "/guilds/{guild_id}/emojis", op: "list_guild_emojis" });
  });
});
