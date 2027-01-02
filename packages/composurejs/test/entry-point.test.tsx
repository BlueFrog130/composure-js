import { describe, expect, test } from "vitest";
import { App, AppConfigError, Button, command, createFactory, entryPoint, Label, Modal, Row, TextInput } from "composurejs";
import { answer, chatInput, entryPoint as invoke, recordLogs } from "composurejs/testing";

const launch = entryPoint({ name: "Launch", description: "Play", handler: (c) => c.launchActivity() });

describe("entryPoint", () => {
  test("is a type 4 Definition: handler 1 when the app answers, 2 when Discord launches", () => {
    expect(launch.definition()).toEqual({ type: 4, name: "Launch", description: "Play", handler: 1 });
    expect(entryPoint({ name: "Launch", handler: "discord", contexts: ["guild"], localizations: { fr: { name: "Lancer", description: "Jouer" } } }).definition()).toEqual({
      type: 4,
      name: "Launch",
      handler: 2,
      contexts: [0],
      name_localizations: { fr: "Lancer" },
      description_localizations: { fr: "Jouer" },
    });
  });

  test("checks Discord's rules: lengths, global only, one per App tree", () => {
    expect(() => entryPoint({ name: "", handler: "discord" })).toThrow(AppConfigError);
    expect(() => entryPoint({ name: "Launch", description: "x".repeat(101), handler: "discord" })).toThrow(/description/);
    expect(() => entryPoint({ name: "Launch", handler: "discord", scope: "dev" } as never)).toThrow('Entry Point "Launch": it is always global, so it takes no scope');
    const two = new App().command(launch).route(new App().command(entryPoint({ name: "Play", handler: "discord" })));
    expect(() => two.check()).toThrow('An app has one Entry Point: "Launch" is at app.route[0] and "Play" at app.route[1].route[0]');
  });

  test("its handler gets the Interaction through the App's middleware, and may answer with anything", async () => {
    const seen: unknown[] = [];
    const app = new App().use((c, next) => (seen.push((c.interaction as { data: { type: number } }).data.type), next())).command(launch);
    expect((await answer(app, invoke("Launch"))).body).toEqual({ type: 12 });
    expect(seen).toEqual([4]);
    const closed = new App().command(entryPoint({ name: "Launch", handler: (c) => c.ephemeral("Back at 8") }));
    expect((await answer(closed, invoke("Launch"))).body).toEqual({ type: 4, data: { content: "Back at 8", flags: 64, allowed_mentions: { parse: ["users"] } } });
  });

  test('with "discord", an Interaction Discord still sends (before Sync) launches the Activity', async () => {
    expect((await answer(new App().command(entryPoint({ name: "Launch", handler: "discord" })), invoke("Launch"))).body).toEqual({ type: 12 });
  });

  test("createFactory types its handler", async () => {
    const f = createFactory<{ Bindings: { OPEN: boolean } }>();
    const app = f.app().command(f.entryPoint({ name: "Launch", handler: (c) => (c.env.OPEN ? c.launchActivity() : "Closed") }));
    expect((await answer(app, invoke("Launch"), { env: { OPEN: false } })).text).toBe("Closed");
  });
});

describe("c.launchActivity", () => {
  const Play = () => (
    <Row>
      <Button onClick={(c) => c.launchActivity()}>Play</Button>
      <Button
        onClick={() => (
          <Modal title="Room" onSubmit={(c) => c.launchActivity()}>
            <Label text="Name">
              <TextInput name="name" />
            </Label>
          </Modal>
        )}
      >
        Room
      </Button>
    </Row>
  );

  test("answers Commands, clicks and modal submits", async () => {
    const app = new App()
      .command(command({ name: "play", description: "P", handler: (c) => c.launchActivity() }))
      .command(command({ name: "menu", description: "M", handler: () => <Play /> }));
    expect((await answer(app, chatInput("play"))).body).toEqual({ type: 12 });
    const menu = await answer(app, chatInput("menu"));
    expect((await answer(app, menu.click("Play"))).body).toEqual({ type: 12 });
    const modal = await answer(app, menu.click("Room"));
    expect((await answer(app, modal.submit({ name: "a" }))).body).toEqual({ type: 12 });
  });

  test("cannot follow a deferral: the error says so, and the user sees the Error Renderer's output", async () => {
    const { logger, entries } = recordLogs();
    const app = new App({ logger, autoDefer: { after: 10 } })
      .command(command({ name: "defer", description: "D", handler: (c) => c.defer(() => c.launchActivity()) }))
      .command(command({ name: "slow", description: "S", handler: async (c) => (await new Promise((r) => setTimeout(r, 40)), c.launchActivity()) }));
    for (const name of ["defer", "slow"]) {
      const res = await answer(app, chatInput(name));
      expect(res.body).toEqual({ type: 5 });
      const requests = await res.settle();
      expect(requests.map((r) => [r.method, r.json])).toEqual([["PATCH", { content: "Something went wrong.", allowed_mentions: { parse: ["users"] } }]]);
    }
    expect(entries.filter((e) => e.level === "error").map((e) => (e.error as Error).message)).toEqual([
      "Once deferred, only a message can answer: open a modal or launch an Activity before other slow work, or set autoDefer: false",
      "Once deferred, only a message can answer: open a modal or launch an Activity before other slow work, or set autoDefer: false",
    ]);
  });
});
