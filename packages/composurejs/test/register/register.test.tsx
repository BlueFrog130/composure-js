// A bot that declares its Env in Register (ADR 0043): typed everywhere, without an annotation or a
// factory. Its own TypeScript program (the tsconfig.json beside it), since Register is global to one.
import { expect, expectTypeOf, test } from "vitest";
import {
  App,
  Button,
  command,
  type ComponentContext,
  createFactory,
  type EventContext,
  Label,
  Modal,
  middleware,
  option,
  type RegisteredEnv,
  Row,
  StringSelect,
  Option,
  TextInput,
  UserSelect,
  userCommand,
} from "composurejs";
import { answer, autocomplete, chatInput } from "composurejs/testing";

interface BotEnv {
  Bindings: { GREETING: string };
  Data: { emoji: string };
  Variables: { locale: "en" | "fr" };
}

declare module "composurejs" {
  interface Register {
    Env: BotEnv;
  }
}

/** Passes only for a `c` with every type of BotEnv. */
function typed(c: Pick<ComponentContext<BotEnv>, "env" | "data" | "var">): string {
  return `${c.env.GREETING} ${c.data.emoji} ${c.var.locale}`;
}

export const Panel = () => (
  <>
    <Row>
      <Button
        onClick={(c) => {
          expectTypeOf(c).toEqualTypeOf<ComponentContext<BotEnv>>();
          expectTypeOf(c.env).toEqualTypeOf<BotEnv["Bindings"]>();
          return c.reply(typed(c));
        }}
      >
        Click
      </Button>
      <Button
        onClick={() => (
          <Modal
            title="Modal"
            onSubmit={(c, v: { what: string }) => {
              expectTypeOf(c.env).toEqualTypeOf<BotEnv["Bindings"]>();
              expectTypeOf(c.data).toEqualTypeOf<BotEnv["Data"]>();
              return `${c.data.emoji} ${v.what}`;
            }}
          >
            <Label text="What">
              <TextInput name="what" />
            </Label>
          </Modal>
        )}
      >
        Open
      </Button>
    </Row>
    <Row>
      <StringSelect
        placeholder="pick"
        onSelect={(c, values) => {
          expectTypeOf(c.env).toEqualTypeOf<BotEnv["Bindings"]>();
          return c.reply(`${c.data.emoji} ${values.join()}`);
        }}
      >
        <Option value="a">A</Option>
      </StringSelect>
    </Row>
    <Row>
      <UserSelect
        onSelect={(c) => {
          expectTypeOf(c.env).toEqualTypeOf<BotEnv["Bindings"]>();
          return c.env.GREETING;
        }}
      />
    </Row>
  </>
);

const locale = middleware((c, next) => {
  expectTypeOf(c.data).toEqualTypeOf<BotEnv["Data"]>();
  c.set("locale", "fr");
  // @ts-expect-error Not one of the Variable's values.
  c.set("locale", "de");
  c.set("locale", "fr");
  return next();
});

const panel = command({
  name: "panel",
  description: "P",
  options: {
    who: option
      .string("Who")
      .autocomplete((c, input) => {
        expectTypeOf(c.env).toEqualTypeOf<BotEnv["Bindings"]>();
        expectTypeOf(c.data).toEqualTypeOf<BotEnv["Data"]>();
        return [`${c.env.GREETING} ${input}`];
      })
      .optional(),
  },
  handler: (c) => {
    expectTypeOf(c.var.locale).toEqualTypeOf<"en" | "fr">();
    return <Panel />;
  },
});

const app = new App({ data: (env) => ({ emoji: env.GREETING === "hey" ? "👋" : "?" }) })
  .use(locale)
  .command(panel)
  .command(userCommand({ name: "Hi", handler: (c) => typed(c) }))
  .onError((_error, c) => typed(c))
  .events((c: EventContext, event) => c.log.info({ msg: c.env.GREETING + event.type }));

test("handlers, middleware and loaders get the registered Env", async () => {
  expectTypeOf(app).toEqualTypeOf<App<BotEnv>>();
  expectTypeOf<RegisteredEnv>().toEqualTypeOf<BotEnv>();
  const options = { env: { GREETING: "hey" } };
  const res = await answer(app, chatInput("panel"), options);
  expect((await answer(app, res.click("Click"), options)).text).toBe("hey 👋 fr");
  expect((await answer(app, res.select("pick", ["a"]), options)).text).toBe("👋 a");
  const modal = await answer(app, res.click("Open"), options);
  expect((await answer(app, modal.submit({ what: "x" }), options)).text).toBe("👋 x");
  expect((await answer(app, autocomplete("panel").focused("who", "al"), options)).data).toEqual({ choices: [{ name: "hey al", value: "hey al" }] });
});

test("createFactory is bound to it, or to the Env it is given", () => {
  const bot = createFactory();
  expectTypeOf(bot.app()).toEqualTypeOf<App<BotEnv>>();
  const other = createFactory<{ Data: number }>();
  other.command({
    name: "other",
    description: "O",
    handler: (c) => {
      expectTypeOf(c.data).toEqualTypeOf<number>();
      return "ok";
    },
  });
});
