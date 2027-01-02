// The test kit: clicking what Background Work leaves, submitting modals as Discord does, permissions.
import { describe, expect, test } from "vitest";
import {
  App,
  Button,
  command,
  defineChoices,
  Ephemeral,
  field,
  form,
  Label,
  Modal,
  Permission,
  RoleSelect,
  Row,
  StringSelect,
  Text,
  TextInput,
  upload,
  File as FileTag,
  UserSelect,
  UserError,
} from "composurejs";
import { answer, type Buildable, chatInput, component, MockTransport, runApp, sendEvent, userCommand, webhookEvent } from "composurejs/testing";
import { createDM, createMessage } from "composurejs/rest";

const Counter = ({ n }: { n: number }) => (
  <>
    <Text>count {n}</Text>
    <Row>
      <Button onClick={() => <Counter n={n + 1} />}>+1</Button>
      <Button onClick={(c) => c.deferUpdate(async () => <Counter n={n + 10} />)}>+10</Button>
      <Button onClick={(c) => c.deferUpdate(async () => c.reply(<Counter n={100} />))}>again</Button>
      <Button onClick={(c) => c.deferUpdate(() => {})}>nothing</Button>
    </Row>
  </>
);

const app = new App()
  .command(command({ name: "counter", description: "C", handler: () => <Counter n={0} /> }))
  .command(command({ name: "slow", description: "S", handler: (c) => c.defer(async () => <Counter n={1} />) }))
  .command(command({ name: "private", description: "P", handler: (c) => c.defer(async () => <Counter n={1} />, { ephemeral: true }) }))
  .command(
    command({
      name: "more",
      description: "M",
      handler: (c) => {
        c.waitUntil(c.client.followup(Ephemeral(<Counter n={5} />)));
        return "first";
      },
    }),
  )
  .command(
    command({
      name: "both",
      description: "B",
      handler: (c) =>
        c.defer(async () => {
          await c.client.editOriginal("working");
          const { id } = await c.client.followup(<Counter n={5} />);
          await c.client.editFollowup(id, <Counter n={6} />);
          return <Counter n={7} />;
        }),
    }),
  )
  .command(command({ name: "raw", description: "R", handler: () => ({ type: 5 }) as const }))
  .command(
    command({
      name: "file",
      description: "F",
      handler: (c) =>
        c.defer(() => (
          <>
            <FileTag src={upload("a.txt", "hello")} />
            <Counter n={3} />
          </>
        )),
    }),
  )
  .command(
    command({
      name: "gone",
      description: "G",
      handler: (c) => {
        c.waitUntil(c.client.deleteOriginal());
        return "bye";
      },
    }),
  );

const ask = (interaction: Buildable) => answer(app, interaction);

describe("final()", () => {
  test("the edited original of a deferred answer can be clicked", async () => {
    const res = await ask(chatInput("slow"));
    expect(res.type).toBe(5);
    const shown = await res.final();
    expect([shown.type, shown.text, shown.isEphemeral]).toEqual([4, "count 1", false]);
    const next = await ask(shown.click("+1"));
    expect([next.type, next.text]).toEqual([7, "count 2"]);
    // What settle() returns is what it always was.
    expect(await res.settle()).toMatchObject([{ method: "PATCH" }]);
  });

  test("an answer that was not deferred is its own final message", async () => {
    const shown = await (await ask(chatInput("counter"))).final();
    expect((await ask(shown.click("+1"))).text).toBe("count 1");
  });

  test("an update of the clicked message, at once or deferred", async () => {
    const first = await ask(chatInput("counter"));
    expect((await (await ask(first.click("+1"))).final()).text).toBe("count 1");
    const clicked = await ask(first.click("+10"));
    expect(clicked.type).toBe(6);
    const shown = await clicked.final();
    expect(shown.text).toBe("count 10");
    expect((await ask(shown.click("+1"))).text).toBe("count 11");
    expect((await (await ask(shown.click("nothing"))).final()).text).toBe("count 10");
  });

  test("a follow-up, keeping what was there before it", async () => {
    const res = await ask(chatInput("more"));
    const shown = await res.final();
    expect([shown.text, shown.isEphemeral]).toEqual(["count 5", true]);
    expect((await ask(shown.click("+1"))).text).toBe("count 6");
    expect((await res.messages()).map((m) => m.text)).toEqual(["first", "count 5"]);

    const again = await ask((await ask(chatInput("counter"))).click("again"));
    expect((await again.messages()).map((m) => m.text)).toEqual(["count 0", "count 100"]);
  });

  test("stays ephemeral through edits and clicks", async () => {
    const shown = await (await ask(chatInput("private"))).final();
    expect(shown.isEphemeral).toBe(true);
    const next = await (await ask(shown.click("+10"))).final();
    expect([next.text, next.isEphemeral]).toEqual(["count 11", true]);
  });

  test("follow-ups and their edits, by the id Discord gave them", async () => {
    const transport = new MockTransport().reply(200, { id: "1" }).reply(200, { id: "2" }).reply(200, { id: "2" }).reply(200, { id: "1" });
    const res = await answer(app, chatInput("both"), { transport });
    const messages = await res.messages();
    expect(messages.map((m) => m.text)).toEqual(["count 6", "count 7"]);
    expect(messages.map((m) => (m.click("+1").build() as unknown as { message: { id: string } }).message.id)).toEqual(["2", "1"]);
  });

  test("files, and a Transport of the test's own", async () => {
    const mock = new MockTransport();
    const res = await answer(app, chatInput("file"), { transport: (request) => mock.fetch(request) });
    const shown = await res.final();
    expect(shown.files.map((f) => f.name)).toEqual(["a.txt"]);
    expect(shown.click("+1")).toBeDefined();
    expect(await res.settle()).toMatchObject([{ method: "PATCH" }]);
  });

  test("a follow-up to a loading reply takes its place, as private as it was", async () => {
    const early = new App().command(
      command({
        name: "x",
        description: "X",
        handler: (c) => {
          c.waitUntil(c.client.followup(Ephemeral("not private")));
          return { type: 5 };
        },
      }),
    );
    const messages = await (await answer(early, chatInput("x"))).messages();
    expect(messages.map((m) => [m.text, m.isEphemeral])).toEqual([["not private", false]]);
  });

  test("a request Discord refused changes nothing", async () => {
    const transport = new MockTransport().reply(400, { code: 50035, message: "Invalid Form Body" });
    const res = await answer(new App({ logger: { level: "silent" } }).route(app), chatInput("more"), { transport });
    expect((await res.messages()).map((m) => m.text)).toEqual(["first"]);
  });

  test("says so when there is no message", async () => {
    await expect((await ask(chatInput("gone"))).final()).rejects.toThrow("This answer leaves no message");
    await expect((await ask(chatInput("raw"))).final()).rejects.toThrow("still shows its loading state");
  });
});

const Colors = defineChoices({ red: "Red", blue: "Blue" });
const everything = form({
  name: field.text({ label: "Name" }).optional(),
  color: field.radio(Colors, { label: "Color" }).optional(),
  colors: field.select(Colors, { label: "Colors" }).optional(),
  who: field.user({ label: "Who" }).optional(),
});
const checks = form({ agree: field.checkbox({ label: "Agree" }), both: field.checkboxes(Colors, { label: "Both" }).optional(), docs: field.files({ label: "Docs" }).optional() });
const needed = form({
  name: field.text({ label: "Name" }),
  role: field.role({ label: "Role" }),
  where: field.channel({ label: "Where" }),
  either: field.mentionable({ label: "Either" }),
});

/** What the last submit of `raw` carried, and the values its handler got. */
const seen: unknown[] = [];

describe("submit()", () => {
  const forms = new App({ logger: { level: "silent" } })
    .command(
      command({
        name: "raw",
        description: "R",
        handler: () => (
          <Modal title="Raw" onSubmit={(c, v) => (seen.push((c.interaction.data as { components: unknown }).components, v), "ok")}>
            <Label text="A">
              <TextInput name="a" value="prefilled" />
            </Label>
            <Label text="B">
              <TextInput name="b" required={false} />
            </Label>
            <Label text="C">
              <StringSelect name="c" options={Colors} required={false} />
            </Label>
            <Label text="D">
              <UserSelect name="d" required={false} />
            </Label>
            <Label text="E">
              <RoleSelect name="e" defaultValues={["7"]} />
            </Label>
          </Modal>
        ),
      }),
    )
    .command(
      command({
        name: "form",
        description: "F",
        handler: () => (
          <Modal
            title="F"
            form={everything}
            values={{ colors: ["blue"] }}
            onSubmit={(_, v) => `${v.name} ${v.color} ${v.colors.join()} ${v.who.map((u) => u.displayName).join()}`}
          />
        ),
      }),
    )
    .command(command({ name: "checks", description: "C", handler: () => <Modal title="C" form={checks} onSubmit={(_, v) => JSON.stringify(v)} /> }))
    .command(
      command({
        name: "needed",
        description: "N",
        handler: () => (
          <Modal
            title="N"
            form={needed}
            onSubmit={(_, v) => [v.name, v.role[0]!.name, v.where[0]!.name, "user" in v.either[0]! ? "user" : (v.either[0] as { name?: string }).name].join()}
          />
        ),
      }),
    );
  const open = (name: string) => answer(forms, chatInput(name));

  test("sends every input as Discord does: prefilled, or empty", async () => {
    await answer(forms, (await open("raw")).submit());
    expect(seen.splice(0)).toEqual([
      [
        { type: 18, component: { type: 4, custom_id: "a", value: "prefilled" } },
        { type: 18, component: { type: 4, custom_id: "b", value: "" } },
        { type: 18, component: { type: 3, custom_id: "c", values: [] } },
        { type: 18, component: { type: 5, custom_id: "d", values: [] } },
        { type: 18, component: { type: 6, custom_id: "e", values: ["7"] } },
      ],
      { a: "prefilled", b: undefined, c: [], d: [], e: ["7"] },
    ]);
  });

  test("a Form's optional Fields come back empty or prefilled; given values keep the input's type", async () => {
    expect((await answer(forms, (await open("form")).submit())).text).toBe("undefined undefined blue ");
    expect((await answer(forms, (await open("form")).submit({ name: "x", color: "red", colors: ["red"], who: ["2"] }))).text).toBe("x red red user2");
    expect((await answer(forms, (await open("checks")).submit())).text).toBe('{"agree":false,"both":[],"docs":[]}');
    const docs = (await open("checks")).submit({ agree: true, both: ["red"] }).files("docs", [{ id: "9", filename: "b.txt" }]);
    expect(JSON.parse((await answer(forms, docs)).text!)).toMatchObject({ agree: true, both: ["red"], docs: [{ id: "9", filename: "b.txt" }] });
  });

  test("the builder's users and roles go in by the Field's name", async () => {
    const opened = await open("form");
    expect((await answer(forms, opened.submit({ name: "x" }).users("who", [{ id: "2", username: "bob", global_name: "Bob" }]))).text).toBe("x undefined blue Bob");
    const submit = (await open("needed")).submit({ name: "x", role: ["3"], where: ["4"] }).roles("either", [{ id: "5", name: "mods" }]);
    expect((await answer(forms, submit)).text).toBe("x,role,general,mods");
  });

  test("a required Field left out is the User Error a user would see", async () => {
    const res = await answer(forms, (await open("needed")).submit({ role: ["3"] }));
    expect([res.text, res.isEphemeral]).toEqual(['"Name" is required.', true]);
    expect(() => res.submit()).toThrow("submit() needs a modal response");
  });

  test("an input the modal does not have throws, naming the ones it has", async () => {
    const opened = await open("form");
    expect(() => opened.submit({ nope: "x" })).toThrow('The modal has no input "nope"; inputs: name, color, colors, who');
  });
});

describe("permissions", () => {
  const guard = new App().command(
    command({
      name: "ban",
      description: "B",
      handler: (c) => {
        if (!c.can(Permission.BanMembers)) throw new UserError("You cannot ban");
        return c.appCan(Permission.BanMembers, Permission.KickMembers) ? "banned" : "I cannot ban";
      },
    }),
  );
  const ban = () => chatInput("ban");

  test("the member's and the app's, as flags or strings", async () => {
    const text = async (i: Buildable) => (await answer(guard, i)).text;
    expect(await text(ban().permissions())).toBe("You cannot ban");
    expect(await text(ban().permissions(Permission.KickMembers))).toBe("You cannot ban");
    expect(await text(ban().permissions(Permission.KickMembers, Permission.BanMembers).appPermissions())).toBe("I cannot ban");
    expect(await text(ban().permissions(String(Permission.BanMembers)).appPermissions(Permission.BanMembers, Permission.KickMembers))).toBe("banned");
    expect(await text(ban().permissions(Permission.Administrator).inGuild("5", { nick: "Al" }).appPermissions(Permission.Administrator))).toBe("banned");
    expect(await text(ban().permissions(Permission.BanMembers).inDm())).toBe("You cannot ban");
  });

  test("on every builder", () => {
    for (const builder of [component("x"), userCommand("x")]) expect(builder.permissions(8n).build().member?.permissions).toBe("8");
  });
});

test("sendEvent sends through the test's own Transport", async () => {
  const paths: string[] = [];
  const events = new App().events(async (c) => void (await createDM(c.bot, "5")));
  const res = await sendEvent(events, webhookEvent("QUEST_USER_ENROLLMENT", {}), {
    transport: async (request) => {
      paths.push(new URL(request.url).pathname);
      return Response.json({ id: "1" });
    },
  });
  expect(paths).toEqual(["/api/v10/users/@me/channels"]);
  expect(res.requests).toMatchObject([{ method: "POST", path: "/users/@me/channels", json: { recipient_id: "5" } }]);
});

test("runApp runs work with the test token and a MockTransport, whatever the App's own", async () => {
  const app = new App<{ Data: { greeting: string } }>({
    data: () => ({ greeting: "loaded" }),
    transport: () => {
      throw new Error("reached Discord");
    },
  });
  const work = (c: Parameters<Parameters<typeof app.run>[2]>[0]) => {
    c.waitUntil(createMessage(c.bot, "5", c.data.greeting));
    return "done";
  };
  const run = await runApp(app, work);
  expect(run.result).toBe("done");
  expect(run.requests).toMatchObject([{ path: "/channels/5/messages", json: { content: "loaded" } }]);
  expect((await runApp(app, work, { data: { greeting: "given" } })).requests[0]!.json).toMatchObject({ content: "given" });
});
