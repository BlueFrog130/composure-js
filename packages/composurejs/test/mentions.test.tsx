// Who a message may ping (ADR 0042): on every way a message reaches Discord, users only unless the
// App or the message says otherwise.
import { describe, expect, test } from "vitest";
import { type AllowedMentions, App, type AppOptions, Button, command, type Context, File, Message, Modal, named, type Output, Row, Text, Update, upload } from "composurejs";
import { BotClient, createForumPost, createMessage, editMessage, executeWebhook, InteractionClient } from "composurejs/rest";
import { answer, chatInput, component, MockTransport, runApp, sendEvent, webhookEvent } from "composurejs/testing";
import { sleep } from "./fake-discord.ts";

const ECHO = "@everyone <@&2> <@1>";
const USERS = { parse: ["users"] };
type Body = { data?: Body; message?: Body; allowed_mentions?: unknown };

/** What the answer of `/x`, and each request it led to, may ping. */
async function pings(handler: (c: Context) => Output | Promise<Output>, options: AppOptions<any> = {}) {
  const res = await answer(new App(options).command(command({ name: "x", description: "X", handler })), chatInput("x"));
  const sent = [res.body as Body, ...(await res.settle()).map((r) => r.json as Body)];
  return sent.map((body) => (body.data ?? body).allowed_mentions);
}

const send: Record<string, (c: Context) => Output | Promise<Output>> = {
  text: () => ECHO,
  "a View": () => <Text>{ECHO}</Text>,
  "c.ephemeral": (c) => c.ephemeral(ECHO),
  "a raw response": () => ({ type: 4, data: { content: ECHO } }),
  "an error": () => {
    throw new Error("no");
  },
  "a View with files": () => (
    <>
      <Text>{ECHO}</Text>
      <File src={upload("a.txt", "a")} />
    </>
  ),
  "c.defer": (c) => c.defer(() => ECHO),
  "Auto Defer": async () => (await sleep(50), ECHO),
  "editOriginal and followup": async (c) => {
    await c.client.editOriginal(ECHO);
    const { id } = await c.client.followup(<Text>{ECHO}</Text>);
    await c.client.editFollowup(id, ECHO);
    await createMessage(c.bot, "1", ECHO);
    return ECHO;
  },
};

describe("without allowedMentions, users only", () => {
  test.each(Object.entries(send))("%s", async (_, handler) => {
    const all = await pings(handler, { autoDefer: { after: 20 } });
    const messages = all.filter((mentions) => mentions !== undefined);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages).toEqual(messages.map(() => USERS));
  });

  test("a deferral and a modal carry none", async () => {
    expect(await pings((c) => c.defer(() => ECHO))).toEqual([undefined, USERS]);
    expect(
      await pings(() => (
        <Modal title="M" customId="m">
          <Text>hi</Text>
        </Modal>
      )),
    ).toEqual([undefined]);
  });

  test("a click's update, of a message the bot may have sent outside an Interaction", async () => {
    const app = new App().command(
      command({
        name: "x",
        description: "X",
        handler: () => (
          <Row>
            <Button onClick={named("echo", () => Update(ECHO))}>e</Button>
          </Row>
        ),
      }),
    );
    const first = await answer(app, chatInput("x"));
    expect((await answer(app, first.click("e"))).body).toMatchObject({ type: 7, data: { allowed_mentions: USERS } });
    expect((await answer(app, component("gone"))).data).toMatchObject({ allowed_mentions: USERS });
  });

  test("a Bot Client made without an App: new messages, edits, webhooks and forum posts", async () => {
    const transport = new MockTransport();
    const bot = new BotClient("t", { transport: transport.fetch });
    await createMessage(bot, "c", ECHO);
    await editMessage(bot, "c", "m", <Text>{ECHO}</Text>);
    await executeWebhook(bot, "w", "t", { content: ECHO });
    await createForumPost(bot, "f", { name: "N", message: ECHO });
    await new InteractionClient("a", "i", "t", { transport: transport.fetch }).callback({ type: 4, data: { content: ECHO } });
    const bodies = transport.requests.map((r) => r.json as Body).map((body) => body.data ?? body.message ?? body);
    expect(bodies.map((body) => body.allowed_mentions)).toEqual([USERS, USERS, USERS, USERS, USERS]);
  });

  test("an edit that leaves the text alone leaves its mentions alone", async () => {
    const transport = new MockTransport();
    await editMessage(new BotClient("t", { transport: transport.fetch }), "c", "m", { flags: 4 });
    expect(transport.requests[0]!.json).toEqual({ flags: 4 });
  });

  test("a reply pings the author it replies to, as Discord does by default", async () => {
    const reply = { message_reference: { message_id: "1" } };
    const mentions = async (allowedMentions?: AllowedMentions) => {
      const transport = new MockTransport();
      await createMessage(new BotClient("t", { transport: transport.fetch, allowedMentions }), "c", "hi", reply);
      return (transport.requests[0]!.json as Body).allowed_mentions;
    };
    expect(await mentions()).toEqual({ parse: ["users"], replied_user: true });
    expect(await mentions({ parse: [] })).toEqual({ parse: [], replied_user: false });
    expect(await mentions({ parse: ["users"], repliedUser: false })).toEqual({ parse: ["users"], replied_user: false });
  });
});

describe("new App({ allowedMentions })", () => {
  const all = { parse: ["users", "roles", "everyone"] } as const;
  const allowedMentions: AllowedMentions = { parse: [...all.parse] };

  test.each(Object.entries(send))("%s", async (_, handler) => {
    const messages = (await pings(handler, { allowedMentions, autoDefer: { after: 20 } })).filter((mentions) => mentions !== undefined);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages).toEqual(messages.map(() => all));
  });

  test("applies to what an Event Handler and app.run send", async () => {
    const app = new App({ allowedMentions: { parse: [] } }).events(async (c) => void (await createMessage(c.bot, "1", ECHO)));
    const { requests } = await sendEvent(app, webhookEvent("QUEST_USER_ENROLLMENT", {}));
    const run = await runApp(app, (c) => createMessage(c.bot, "1", ECHO));
    expect([...requests, ...run.requests].map((r) => (r.json as Body).allowed_mentions)).toEqual([{ parse: [] }, { parse: [] }]);
  });

  test("is checked with the App", () => {
    const app = new App({ allowedMentions: { parse: ["users"], users: ["1"] } });
    expect(() => app.check()).toThrow(/^new App\(\{ allowedMentions \}\): .* not both$/);
  });
});

test("a message overrides both", async () => {
  const quiet = <Message allowedMentions={{ parse: [] }}>{ECHO}</Message>;
  const own = async (c: Context) => {
    await createMessage(c.bot, "1", quiet);
    await createMessage(c.bot, "1", ECHO, { allowed_mentions: { parse: [] } });
    return quiet;
  };
  const none = { parse: [] };
  expect(await pings(own)).toEqual([none, none, none]);
  expect(await pings(own, { allowedMentions: { parse: ["roles"] } })).toEqual([none, none, none]);
});
