// app.onCustomId: custom_ids no handler wrote, such as another library's (ADR 0015).
import { describe, expect, expectTypeOf, test, vi } from "vitest";
import { App, Button, command, type Context, named, OUTDATED_MESSAGE, Row, Text } from "composurejs";
import { answer, chatInput, component, modalSubmit } from "composurejs/testing";

export const Kept = ({ n }: { n: number }) => (
  <Row>
    <Button onClick={named("kept", (c) => c.reply(`kept ${n}`))}>Kept</Button>
    <Button customId="own-id">Own</Button>
  </Row>
);

function setup() {
  const seen: string[] = [];
  const app = new App()
    .command(command({ name: "x", description: "X", handler: () => <Kept n={1} /> }))
    .use((c, next) => (c.user.id === "13" ? c.ephemeral("blocked") : next()))
    .onCustomId((c, id) => {
      seen.push(id);
      if (id.startsWith("vote_")) return <Text>voted {id.slice(5)}</Text>;
      if (id === "text") return "hi";
      if (id === "values") return `chose ${(c.interaction.data as { values: string[] }).values.join()}`;
      if (id === "form") return c.ephemeral("sent");
      return undefined;
    });
  return { app, seen };
}

test("answers another library's components and modals, as a handler would", async () => {
  const { app } = setup();
  const voted = await answer(app, component("vote_12:yes").onMessage({ flags: 1 << 15 }));
  expect([voted.type, voted.text]).toEqual([7, "voted 12:yes"]);
  expect((await answer(app, component("text"))).body).toMatchObject({ type: 4, data: { content: "hi" } });
  expect((await answer(app, component("values").values(["a", "b"]))).text).toBe("chose a,b");
  expect((await answer(app, modalSubmit("form"))).text).toBe("sent");
  expect((await answer(app, component("vote_1").by({ id: "13" }))).text).toBe("blocked");
});

test("what it does not know gets the Fallback; a customId prop reaches it", async () => {
  const { app, seen } = setup();
  const res = await answer(app, chatInput("x"));
  const own = await answer(app, res.click("Own"));
  expect([own.text, own.isEphemeral]).toEqual([OUTDATED_MESSAGE, true]);
  for (const id of ['{"json":1}', "a~b:c", "unknown"]) expect((await answer(app, component(id))).text).toBe(OUTDATED_MESSAGE);
  expect(seen).toEqual(["own-id", '{"json":1}', "a~b:c", "unknown"]);
});

describe("ids composurejs wrote never reach it", () => {
  test.each([
    ["a generated id that is gone", "_gSRbP8h:n1"],
    ["a generated id without Captures", "_gSRbP8h"],
    ["a gone handler of a Command", "gone~71ux6:n1"],
    ["a gone Command, with its Auto Defer mark", "_gSRbP8h~zzzzz1"],
    ["Captures that no longer fit", "kept:n1:n2"],
    ["Captures that do not decode", "kept:x"],
  ])("%s", async (_, id) => {
    const { app, seen } = setup();
    expect((await answer(app, component(id))).text).toBe(OUTDATED_MESSAGE);
    expect(seen).toEqual([]);
  });

  test("a handler that is still there answers", async () => {
    const { app, seen } = setup();
    expect((await answer(app, component("kept:n2"))).text).toBe("kept 2");
    expect(seen).toEqual([]);
  });
});

test("an error goes to the Error Renderer; one App in a tree sets it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fail = () => {
    throw new Error("no");
  };
  expect((await answer(new App().onCustomId(fail), component("x"))).text).toBe("Something went wrong.");
  expect(() => new App().onCustomId(fail).onCustomId(fail)).toThrow("onCustomId is already set on this App");
  const twice = new App().onCustomId(fail).route(new App().onCustomId(fail));
  expect(() => twice.check()).toThrow("onCustomId is set twice in one App tree: at app and at app.route[0]");
});

test("its c has a component's or a modal submit's Interaction", () => {
  new App<{ Data: { n: number } }>().onCustomId((c, id) => {
    expectTypeOf(c.data).toEqualTypeOf<{ n: number }>();
    expectTypeOf(id).toEqualTypeOf<string>();
    expectTypeOf(c).toExtend<Context<{ Data: { n: number } }, any>>();
    return c.interaction.data.custom_id;
  });
});
