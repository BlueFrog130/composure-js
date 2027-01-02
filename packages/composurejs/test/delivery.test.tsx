// Every kind of answer, delivered every way: what the user ends up seeing (ADR 0007, 0027).
import { describe, expect, test, vi } from "vitest";
import {
  App,
  Button,
  command,
  Container,
  type Context,
  File,
  option,
  upload,
  Ephemeral,
  Message,
  Modal,
  type Output,
  Row,
  Text,
  TextInput,
  Label,
  Update,
  UserError,
} from "composurejs";
import { answer, autocomplete, chatInput, MockTransport, recordLogs, TestPlatform } from "composurejs/testing";
import { FakeDiscord } from "./fake-discord.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const form = (
  <Modal title="Form" customId="form">
    <Label text="Why?">
      <TextInput name="why" />
    </Label>
  </Modal>
);

const answers: Record<string, (c: Context) => Output> = {
  text: () => "hi",
  View: () => <Text>hi</Text>,
  "c.ephemeral": (c) => c.ephemeral("hi"),
  "<Message ephemeral>": () => (
    <Message ephemeral>
      <Text>hi</Text>
    </Message>
  ),
  "c.reply": (c) => c.reply(<Text>hi</Text>),
  raw: () => ({ type: 4, data: { content: "hi" } }),
  "raw, ephemeral": () => ({ type: 4, data: { content: "hi", flags: 64 } }),
  Update: () => Update("hi"),
  Modal: () => form,
  Activity: (c) => c.launchActivity(),
  "User Error": () => {
    throw new UserError("no");
  },
  nothing: () => undefined as never,
};

const slowly =
  (answer: (c: Context) => Output) =>
  async (c: Context): Promise<Output> => (await sleep(50), answer(c));

type Way = (answer: (c: Context) => Output) => (c: Context) => Output | Promise<Output>;
const ways: Record<string, Way> = {
  direct: (answer) => answer,
  "c.defer": (answer) => (c) => c.defer(() => answer(c)),
  "c.defer, private": (answer) => (c) => c.defer(() => answer(c), { ephemeral: true }),
  "c.deferUpdate": (answer) => (c) => c.deferUpdate(() => answer(c)),
  "Auto Defer": (answer) => slowly(answer),
  "Auto Defer, then c.defer": (answer) => slowly((c) => c.defer(() => answer(c))),
  "Auto Defer, then c.defer, private": (answer) => slowly((c) => c.defer(() => answer(c), { ephemeral: true })),
  "Auto Defer, then c.deferUpdate": (answer) => slowly((c) => c.deferUpdate(() => answer(c))),
};

/**
 * One line per kind of answer, one column per way: `hi` a public message, `(hi)` a private one,
 * `=hi` the clicked message replaced, `err` the generic message, `-` nothing new.
 */
async function table(names: string[], see: (way: string, kind: string, options: { waitUntil: boolean }) => Promise<string>): Promise<string> {
  const rows = Object.keys(answers).map(async (kind) => {
    const cells = names.map(async (way) => {
      const shown = await see(way, kind, { waitUntil: true });
      // The same when the callback endpoint stands in for the HTTP response.
      expect(await see(way, kind, { waitUntil: false }), `${way}, ${kind}, without waitUntil`).toBe(shown);
      if (/ephemeral/.test(kind)) expect(shown, `${way}, ${kind}`).not.toContain("public: hi");
      return short(shown).padEnd(6);
    });
    return `${kind.padEnd(19)} ${(await Promise.all(cells)).join(" ")}`.trimEnd();
  });
  return `\n${(await Promise.all(rows)).join("\n")}\n`;
}

function short(shown: string): string {
  const text = shown.replaceAll("Something went wrong.", "err").replace(/^(?:public|private): \[card\](?: \| )?/, "");
  return text === ""
    ? "-"
    : text
        .replace(/^private: (.+)$/, "($1)")
        .replace(/^public: /, "")
        .replace(/^=\w+: /, "=")
        .replace(/^modal: .*/, "opens");
}

/** Off unless the way is about it: a busy machine makes any handler slow. */
const autoDeferFor = (way: string) => (way.startsWith("Auto Defer") ? { after: 1 } : false);

function seeCommand(autoDefer?: "ephemeral") {
  return (way: string, kind: string, options: { waitUntil: boolean }) => {
    const discord = new FakeDiscord();
    const app = new App({ logger: recordLogs().logger, transport: discord.fetch, autoDefer: autoDeferFor(way) }).command(
      command({ name: "x", description: "X", ...(autoDefer && { autoDefer }), handler: ways[way]!(answers[kind]!) as never }),
    );
    return discord.see(app, chatInput("x"), options);
  };
}

const Card = ({ way, kind, ephemeral }: { way: string; kind: string; ephemeral: boolean }) => (
  <Message ephemeral={ephemeral}>
    <Row>
      <Button onClick={(c) => ways[way]!(answers[kind]!)(c)}>card</Button>
    </Row>
  </Message>
);

/** A click on a message that says "[card]". */
function seeClick(ephemeral: boolean) {
  return async (way: string, kind: string, options: { waitUntil: boolean }) => {
    const discord = new FakeDiscord();
    const card = command({ name: "card", description: "C", handler: () => <Card way={way} kind={kind} ephemeral={ephemeral} /> });
    const click = (await answer(new App({ autoDefer: false }).command(card), chatInput("card"))).click("card");
    const shown = await discord.see(new App({ logger: recordLogs().logger, transport: discord.fetch, autoDefer: autoDeferFor(way) }).command(card), click, options);
    return /^\w+: \[card\]/.test(shown) ? shown : `=${shown}`;
  };
}

test("a Command", async () => {
  const names = ["direct", "c.defer", "c.defer, private", "Auto Defer", "Auto Defer, then c.defer", "Auto Defer, then c.defer, private"];
  expect(await table(names, seeCommand())).toMatchInlineSnapshot(`
    "
    text                hi     hi     (hi)   hi     hi     (hi)
    View                hi     hi     (hi)   hi     hi     (hi)
    c.ephemeral         (hi)   err    (hi)   (hi)   err    (hi)
    <Message ephemeral> (hi)   err    (hi)   (hi)   err    (hi)
    c.reply             hi     hi     (hi)   hi     hi     (hi)
    raw                 hi     hi     (hi)   hi     hi     (hi)
    raw, ephemeral      (hi)   err    (hi)   (hi)   err    (hi)
    Update              (err)  err    (err)  (err)  err    (err)
    Modal               opens  err    (err)  err    err    (err)
    Activity            opens  err    (err)  err    err    (err)
    User Error          (no)   no     (no)   (no)   no     (no)
    nothing             (err)  err    (err)  (err)  err    (err)
    "
  `);
});

test('a Command with autoDefer: "ephemeral"', async () => {
  expect(await table(["Auto Defer", "Auto Defer, then c.defer", "Auto Defer, then c.defer, private"], seeCommand("ephemeral"))).toMatchInlineSnapshot(`
    "
    text                (hi)   (hi)   (hi)
    View                (hi)   (hi)   (hi)
    c.ephemeral         (hi)   (err)  (hi)
    <Message ephemeral> (hi)   (err)  (hi)
    c.reply             (hi)   (hi)   (hi)
    raw                 (hi)   (hi)   (hi)
    raw, ephemeral      (hi)   (err)  (hi)
    Update              (err)  (err)  (err)
    Modal               (err)  (err)  (err)
    Activity            (err)  (err)  (err)
    User Error          (no)   (no)   (no)
    nothing             (err)  (err)  (err)
    "
  `);
});

test("a click on a public message", async () => {
  expect(await table(Object.keys(ways), seeClick(false))).toMatchInlineSnapshot(`
    "
    text                hi     hi     (hi)   =hi    hi     hi     (hi)   =hi
    View                =hi    hi     (hi)   =hi    =hi    hi     (hi)   =hi
    c.ephemeral         (hi)   err    (hi)   (hi)   (hi)   (err)  (hi)   (hi)
    <Message ephemeral> (err)  err    (hi)   (err)  (err)  (err)  (hi)   (err)
    c.reply             hi     hi     (hi)   hi     hi     hi     (hi)   hi
    raw                 hi     hi     (hi)   hi     hi     hi     (hi)   hi
    raw, ephemeral      (hi)   err    (hi)   (hi)   (hi)   (err)  (hi)   (hi)
    Update              =hi    err    (err)  =hi    =hi    (err)  (err)  =hi
    Modal               opens  err    (err)  (err)  (err)  (err)  (err)  (err)
    Activity            opens  err    (err)  (err)  (err)  (err)  (err)  (err)
    User Error          (no)   no     (no)   (no)   (no)   (no)   (no)   (no)
    nothing             (err)  err    (err)  -      (err)  (err)  (err)  -
    "
  `);
});

test("a click on a private message", async () => {
  expect(await table(Object.keys(ways), seeClick(true))).toMatchInlineSnapshot(`
    "
    text                hi     hi     (hi)   =hi    hi     hi     (hi)   =hi
    View                =hi    hi     (hi)   =hi    =hi    hi     (hi)   =hi
    c.ephemeral         (hi)   err    (hi)   (hi)   (hi)   (err)  (hi)   (hi)
    <Message ephemeral> =hi    err    (hi)   =hi    =hi    (err)  (hi)   =hi
    c.reply             hi     hi     (hi)   hi     hi     hi     (hi)   hi
    raw                 hi     hi     (hi)   hi     hi     hi     (hi)   hi
    raw, ephemeral      (hi)   err    (hi)   (hi)   (hi)   (err)  (hi)   (hi)
    Update              =hi    err    (err)  =hi    =hi    (err)  (err)  =hi
    Modal               opens  err    (err)  (err)  (err)  (err)  (err)  (err)
    Activity            opens  err    (err)  (err)  (err)  (err)  (err)  (err)
    User Error          (no)   no     (no)   (no)   (no)   (no)   (no)   (no)
    nothing             (err)  err    (err)  -      (err)  (err)  (err)  -
    "
  `);
});

/** What the user sees from `/x`, answered by `handler`, and the App's logs. */
async function seeX(
  handler: (c: Context) => unknown,
  { latency = 0, app = new App(), autoDefer = false }: { latency?: number; app?: App; autoDefer?: { after: number } | false } = {},
) {
  const discord = new FakeDiscord(latency);
  const { logger, entries } = recordLogs();
  const root = new App({ logger, transport: discord.fetch, autoDefer }).route(app).command(command({ name: "x", description: "X", handler: handler as never }));
  const shown = await discord.see(root, chatInput("x"));
  return { shown, requests: discord.requests, errors: entries.filter((e) => e.level === "error").map((e) => e.msg) };
}

describe("before the first answer reaches Discord (404)", () => {
  const latency = 100;

  test("edits, deletes and follow-ups are sent again", async () => {
    const edited = await seeX((c) => c.defer(() => "hi"), { latency });
    expect([edited.shown, edited.requests]).toEqual(["public: hi", ["PATCH @original 404", "PATCH @original 200"]]);

    const replaced = await seeX(
      slowly((c) => c.ephemeral("hi")),
      { latency, autoDefer: { after: 1 } },
    );
    expect([replaced.shown, replaced.requests]).toEqual(["private: hi", ["DELETE @original 404", "DELETE @original 204", "POST test-interaction-token 200"]]);

    const both = await seeX((c) => c.defer(async () => (await c.client.followup(c.ephemeral("psst")), "hi"), { ephemeral: true }), { latency });
    // Discord turns the first follow-up after a loading reply into an edit of it.
    expect(both.shown).toBe("private: hi");
  });

  test("a click's failure still reaches the user", async () => {
    const discord = new FakeDiscord(latency);
    const app = new App({ logger: recordLogs().logger, transport: discord.fetch }).command(
      command({ name: "card", description: "C", handler: () => <Card way="c.deferUpdate" kind="User Error" ephemeral={false} /> }),
    );
    expect(await discord.see(app, (await answer(app, chatInput("card"))).click("card"))).toBe("public: [card] | private: no");
    expect(discord.requests).toEqual(["POST test-interaction-token 404", "POST test-interaction-token 200"]);
  });

  test("an expired token fails after a few seconds from the Interaction, and at once later on", async () => {
    const { InteractionClient } = await import("composurejs/rest");
    vi.useFakeTimers();
    try {
      const transport = new MockTransport();
      for (let i = 0; i < 20; i++) transport.reply(404, { code: 10015, message: "Unknown Webhook" });
      const client = new InteractionClient("1", "2", "token", { transport: transport.fetch });
      const first = client.followup("hi").catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(4000);
      expect(await first).toMatch(/Unknown Webhook/);
      const tries = transport.requests.length;
      expect(tries).toBeLessThan(8);
      await expect(client.deleteOriginal()).rejects.toThrow(/Unknown Webhook/);
      expect(transport.requests).toHaveLength(tries + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("text and Components V2", () => {
  test("text onto a View becomes a Text Display", async () => {
    expect((await seeX((c) => c.defer(async () => (await c.client.editOriginal(<Text>50%</Text>), "hi")))).shown).toBe("public: hi");
    const failed = await seeX((c) =>
      c.defer(async () => {
        await c.client.editOriginal(<Text>50%</Text>);
        throw new UserError("no");
      }),
    );
    expect(failed.shown).toBe("public: no");
    // Also after an answer that was not deferred, and for follow-ups.
    const later = (c: Context) => {
      c.waitUntil(
        (async () => {
          await sleep(5);
          await c.client.editOriginal("edited");
          const followup = await c.client.followup(<Text>one</Text>);
          await c.client.editFollowup(followup.id, "two");
        })(),
      );
      return <Text>hi</Text>;
    };
    expect((await seeX(later)).shown).toBe("public: edited | public: two");
  });

  test("a View onto text clears the text", async () => {
    expect((await seeX((c) => c.defer(async () => (await c.client.editOriginal("Working.."), (<Text>hi</Text>))))).shown).toBe("public: hi");
  });

  test("a fresh loading reply takes text as content", async () => {
    const res = await answer(new App().command(command({ name: "x", description: "X", handler: (c) => c.defer(() => "hi") })), chatInput("x"));
    expect((await res.settle())[0]?.json).toEqual({ content: "hi" });
  });
});

describe("failures always leave the user with a message", () => {
  const fail = () => {
    throw new UserError("no");
  };

  test("an Error Renderer whose output is invalid, or refused by Discord", async () => {
    const invalid = new App().onError(() => <Container>{""}</Container>);
    expect((await seeX(fail, { app: invalid })).shown).toBe("private: no");
    expect((await seeX((c) => c.defer(fail), { app: invalid })).shown).toBe("public: no");
    const modal = new App().onError(() => form);
    expect((await seeX((c) => c.defer(fail), { app: modal })).shown).toBe("public: no");
    const refused = new App().onError(() => ({ type: 4, data: { components: [{ type: 10, content: "no flag" }] } }) as never);
    expect((await seeX((c) => c.defer(fail), { app: refused })).shown).toBe("public: no");
  });

  test("a private Error Renderer output replaces a public loading reply", async () => {
    const app = new App().onError((error) => Ephemeral(`Sorry: ${(error as Error).message}`));
    expect((await seeX((c) => c.defer(fail), { app })).shown).toBe("private: Sorry: no");
  });

  test("an empty or over-long User Error", async () => {
    for (const handler of [
      () => {
        throw new UserError("");
      },
      (c: Context) =>
        c.defer(() => {
          throw new UserError(" ");
        }),
    ]) {
      expect((await seeX(handler)).shown).toMatch(/Something went wrong/);
    }
    const long = await seeX(() => {
      throw new UserError("e".repeat(2001));
    });
    expect(long.shown).toBe(`private: ${"e".repeat(2000)}`);
  });

  test("when a private answer cannot replace the loading reply, it is not sent", async () => {
    const transport = new MockTransport().reply(403, { code: 50001, message: "Missing Access" });
    const app = new App({ logger: recordLogs().logger, autoDefer: { after: 1 } }).command(
      command({ name: "x", description: "X", handler: async (c) => (await sleep(50), c.ephemeral("secret")) }),
    );
    const requests = await (await answer(app, chatInput("x"), { transport })).settle();
    expect(JSON.stringify(requests.map((r) => r.json))).not.toContain("secret");
  });
});

test("text over 2000 characters is an error, however it is sent", async () => {
  const long = "é".repeat(2001);
  for (const handler of [() => long, (c: Context) => c.defer(() => long), () => ({ type: 4, data: { content: long } }), (c: Context) => c.client.followup(long)]) {
    expect((await seeX(handler)).shown).toMatch(/Something went wrong/);
  }
  // Counted in characters, not UTF-16 units.
  expect((await seeX(() => "😀".repeat(1500))).shown).toContain("😀");
});

test("a private message is only sent where it stays private", async () => {
  const { createMessage } = await import("composurejs/rest");
  const secret = () => (
    <Message ephemeral>
      <Text>hi</Text>
    </Message>
  );
  const { shown, errors } = await seeX(async (c) => (await createMessage(c.bot, "1", secret()), "sent"));
  expect([shown, errors]).toEqual(["private: Something went wrong.", ["Handler failed"]]);
  expect((await seeX((c) => c.defer(async () => (await c.client.editOriginal(secret()), "sent")))).shown).toBe("public: Something went wrong.");
  expect((await seeX((c) => c.defer(async () => (await c.client.editOriginal(secret()), secret()), { ephemeral: true }))).shown).toBe("private: hi");
});

test("autocomplete answered with anything but Choices shows none", async () => {
  const q = option.string("Q").autocomplete(() => ["a"]);
  const search = command({ name: "s", description: "S", options: { q }, handler: () => "x" });
  for (const output of [Ephemeral("Mods only"), <Text>no</Text>]) {
    const res = await answer(new App().use(() => output).command(search), autocomplete("s").focused("q", "a"));
    expect(res.body).toEqual({ type: 8, data: { choices: [] } });
  }
  let ran = false;
  const platform = new TestPlatform();
  const app = new App().use((c) => c.defer(() => ((ran = true), "x"))).command(search);
  expect((await answer(app, autocomplete("s").focused("q", "a"), { platform })).type).toBe(8);
  expect([ran, platform.pending]).toEqual([false, 0]);
});

test("without waitUntil, work does not start when the callback fails", async () => {
  let ran = false;
  const transport = new MockTransport().reply(400, { message: "Invalid Form Body" });
  const app = new App({ logger: recordLogs().logger }).command(command({ name: "x", description: "X", handler: (c) => c.defer(() => ((ran = true), "x")) }));
  const res = await answer(app, chatInput("x"), { transport, platform: {} });
  expect([res.text, res.isEphemeral, ran]).toEqual(["Something went wrong.", true, false]);
});

let onSubmit: (c: Context) => Output | Promise<Output>;
const submitted = (c: Context) => onSubmit(c);

test("a modal opened by a Command has no message to update", async () => {
  const ask = command({
    name: "ask",
    description: "A",
    handler: () => (
      <Modal title="Form" onSubmit={submitted}>
        <Label text="Why?">
          <TextInput name="why" />
        </Label>
      </Modal>
    ),
  });
  for (const output of [() => Update("x"), (c: Context) => c.deferUpdate(() => "x"), () => ({ type: 6 }) as Output]) {
    onSubmit = output;
    const { logger, entries } = recordLogs();
    const app = new App({ logger }).command(ask);
    const res = await answer(app, (await answer(app, chatInput("ask"))).submit({ why: "y" }));
    expect([res.type, res.text]).toEqual([4, "Something went wrong."]);
    expect((entries.at(-1)?.error as Error).message).toMatch(/needs a clicked message/);
  }
});

test("files go with a deferred answer", async () => {
  const shown = await seeX((c) =>
    c.defer(() => (
      <>
        <Text>hi</Text>
        <File src={upload("a.txt", "a")} />
      </>
    )),
  );
  expect(shown.shown).toBe("public: hi");
});
