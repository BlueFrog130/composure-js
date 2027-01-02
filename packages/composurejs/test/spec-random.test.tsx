// Random Views and Command Definitions against Discord's OpenAPI spec: whatever render and the
// definers accept, the spec must accept too, or a user sees "This interaction failed" with no error.
// The values lean on the edges of each rule, and the seed is fixed, so a failure always reproduces.
import { SyncError, targets } from "composurejs/sync";
import { expect, test } from "vitest";
import {
  App,
  AppConfigError,
  Button,
  ChannelSelect,
  Checkbox,
  CheckboxGroup,
  command,
  Container,
  File,
  FileUpload,
  Gallery,
  group,
  Item,
  Label,
  MentionableSelect,
  Message,
  Modal,
  option,
  Option,
  RadioGroup,
  render,
  RenderError,
  RoleSelect,
  Row,
  Section,
  Separator,
  StringSelect,
  Text,
  TextInput,
  Thumbnail,
  upload,
  userCommand,
  UserSelect,
} from "composurejs";
import { createNode, type Child } from "../src/jsx/node.ts";
import type { AnyOption } from "../src/options.ts";
import { requestBody, violations } from "./openapi.ts";

/** mulberry32. */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    some: (p: number) => next() < p,
    pick: <const T,>(values: readonly T[]): T => values[int(0, values.length - 1)]!,
    list: <T,>(min: number, max: number, make: (i: number) => T): T[] => Array.from({ length: int(min, max) }, (_, i) => make(i)),
    /** Each of the props, or not. */
    maybe: <T extends object>(props: T, p = 0.35): Partial<T> => Object.fromEntries(Object.entries(props).filter(() => next() < p)) as Partial<T>,
  };
}

const ID = "123456789012345678";

/** Counts what the spec rejects by rule, so one run reports every kind of failure. */
function tally() {
  const kinds = new Map<string, string>();
  let accepted = 0;
  return {
    kinds,
    add(errors: string[], sent: unknown) {
      accepted++;
      for (const e of errors) {
        const kind = e.replace(/\[\d+\]/g, "[]");
        if (!kinds.has(kind)) kinds.set(kind, JSON.stringify(sent).slice(0, 200));
      }
    },
    get accepted() {
      return accepted;
    },
  };
}

test("what render accepts, the spec accepts", async () => {
  const { int, some, pick, list, maybe } = random(42);
  let n = 0;
  const unique = (prefix: string) => `${prefix}${n++}`;
  const text = (): Child => pick(["a", "", " ", "hello **w**", "é漢😀", "x".repeat(100), "y".repeat(4000), 5, null, false]);
  const description = (max: number) => pick(["", "d", "d".repeat(max), "d".repeat(max + 1)]);
  const customId = () => pick([unique("c"), unique("c"), unique("c"), "z".repeat(100), "z".repeat(101)]);
  const emoji = () =>
    pick([
      "👍",
      "",
      "<:a:123456789012345678>",
      "<a:b:123456789012345678>",
      { id: ID, name: "a", animated: true },
      { name: "👍" },
      { name: "n".repeat(33) },
      { id: "a", name: "a" },
      {},
    ]);
  const src = () => pick(["https://x.test/a.png", "attachment://a.png", upload(unique("f"), "x"), "not a url", "/a.png", `https://x.test/${"a".repeat(2048)}`]);
  const id = () => pick([0, 1, 2, unique("").length + 100, -1, 1.5, 2 ** 31]);
  const ids = () => pick([[], [ID], [ID, `${ID}1`], ["me"], Array.from({ length: 26 }, (_, i) => `${ID}${i}`)]);
  const el = (tag: (props: any) => unknown, props: object, ...children: unknown[]) => createNode(tag.name, { ...props, children });

  const button = () => {
    const label = pick(["ok", "l".repeat(80), "l".repeat(81), ""]);
    switch (int(0, 5)) {
      case 0:
        return el(Button, { url: pick(["https://a.test", "discord://-/channels/1", "a.test", "/docs", `https://a.test/${"u".repeat(512)}`, ""]), label });
      case 1:
        return el(Button, { skuId: pick([ID, "gold"]) });
      default:
        return el(Button, { customId: customId(), ...maybe({ style: pick(["primary", "danger"]), emoji: emoji(), disabled: true, id: id() }) }, label);
    }
  };
  const options = (min: number, max: number) =>
    list(min, max, (i) => el(Option, { value: `v${i}`, label: pick(["L", "L".repeat(100)]), ...maybe({ description: description(100), default: some(0.5) }, 0.2) }));
  const select = (modal: boolean) => {
    const tag = pick([StringSelect, UserSelect, RoleSelect, MentionableSelect, ChannelSelect]);
    const props = {
      ...(modal ? { name: unique("i") } : { customId: customId() }),
      ...maybe({ placeholder: description(150), minValues: int(-1, 26), maxValues: int(0, 26), ...(modal ? { required: some(0.5) } : { disabled: true }) }),
      ...(tag === ChannelSelect && maybe({ channelTypes: pick([[0, 5], [0, 0], []]) })),
      ...(tag === MentionableSelect ? maybe({ defaultValues: [{ id: ID, type: "user" }] }) : tag !== StringSelect && maybe({ defaultValues: ids() })),
    };
    return el(tag, props, ...(tag === StringSelect ? options(0, 26) : []));
  };
  const row = () => el(Row, maybe({ id: id() }, 0.1), ...(some(0.4) ? [select(false)] : list(1, 6, button)));
  const textBlock = () => (some(0.3) ? text() : el(Text, maybe({ id: id() }, 0.1), text(), text()));
  const section = () =>
    el(
      Section,
      { accessory: some(0.5) ? button() : el(Thumbnail, { src: src(), ...maybe({ description: description(1024), spoiler: true }) }) },
      ...list(0, 4, () => el(Text, {}, text())),
    );
  const gallery = () =>
    el(Gallery, {}, ...list(0, 11, () => el(Item, { src: some(0.8) ? "https://x.test/a.png" : src(), ...maybe({ description: some(0.8) ? "d" : description(1024) }) })));
  const container = (): unknown =>
    el(Container, maybe({ accentColor: pick([0, 0xffffff, 0x1000000, -1, 1.5]), spoiler: true, id: id() }), ...list(0, 5, () => (some(0.95) ? block(1) : container())));
  const block = (depth = 0): unknown => {
    const kind = int(0, 9);
    if (kind < 2) return textBlock();
    if (kind < 5) return row();
    if (kind === 5) return section();
    if (kind === 6) return gallery();
    if (kind === 7) return el(Separator, maybe({ divider: false, spacing: pick(["small", "large"]) }));
    if (kind === 8) return el(File, { src: some(0.5) ? "attachment://a.png" : upload(unique("f"), "x"), ...maybe({ spoiler: true }) });
    return depth === 0 ? container() : textBlock();
  };
  const message = () => {
    const blocks = list(1, pick([1, 2, 12]), () => block());
    const mentions = {
      parse: pick([["users"], ["everyone"], []]),
      ...maybe({
        users: pick([[ID], [ID, ID], ["me"]]),
        roles: pick([
          [],
          Array(101)
            .fill(ID)
            .map((v, i) => `${v}${i}`),
        ]),
        repliedUser: true,
      }),
    };
    return el(Message, maybe({ ephemeral: true, suppressNotifications: true, allowedMentions: mentions }, 0.1), ...blocks);
  };
  const input = () => {
    const props = { name: unique("i"), ...maybe({ required: some(0.5) }) };
    const counts = (max: number) => maybe({ minValues: int(-1, max + 1), maxValues: int(0, max + 1) });
    switch (int(0, 5)) {
      case 0: {
        const limits = maybe({ minLength: pick([-1, 0, 1, 1.5, 4001]), maxLength: pick([0, 1, 2.5, 4000, 4001]) }, 0.2);
        return el(TextInput, { ...props, ...limits, ...maybe({ paragraph: true, placeholder: description(100), value: "v" }) });
      }
      case 1:
        return el(RadioGroup, props, ...options(0, 11));
      case 2:
        return el(CheckboxGroup, { ...props, ...counts(10) }, ...options(0, 11));
      case 3:
        return el(Checkbox, { name: props.name, ...maybe({ default: true }) });
      case 4:
        return el(FileUpload, {
          ...props,
          ...counts(10),
          ...maybe({ fileTypes: pick([["image"], ["image", ".pdf"], [], [`.${"a".repeat(16)}`], [".x", ".x"], [""], Array.from({ length: 11 }, (_, i) => `.${i}`)]) }),
        });
      default:
        return select(true);
    }
  };
  const label = () => el(Label, { text: pick(["l", "l".repeat(45), "l".repeat(46), ""]), ...maybe({ description: description(100) }, 0.2) }, input());
  const modal = () => el(Modal, { title: pick(["T", "T".repeat(45), "T".repeat(46), ""]), customId: customId() }, ...list(0, 6, () => (some(0.2) ? textBlock() : label())));

  const result = tally();
  for (let i = 0; i < 10_000; i++) {
    n = 0;
    const view = some(0.4) ? modal() : message();
    let rendered;
    try {
      rendered = await render(view as Child);
    } catch (error) {
      if (!(error instanceof RenderError)) throw error;
      continue;
    }
    const sent = JSON.parse(JSON.stringify({ type: rendered.kind === "modal" ? 9 : 4, data: rendered.data })) as unknown;
    result.add(violations(rendered.kind === "modal" ? "ModalInteractionCallbackRequest" : "CreateMessageInteractionCallbackRequest", sent), sent);
  }
  expect([...result.kinds]).toEqual([]);
  // Most Views break some rule; enough must pass for the run to mean anything.
  expect(result.accepted).toBeGreaterThan(1500);
});

/** `nsfw` is documented but not in the spec, which also has the permission digits Discord takes as a number. */
function asSpecified(definition: Record<string, unknown>): Record<string, unknown> {
  const { default_member_permissions: permissions } = definition;
  const out: Record<string, unknown> = { ...definition };
  if (typeof permissions === "string" && /^\d+$/.test(permissions)) out.default_member_permissions = Number(permissions);
  delete out.nsfw;
  return out;
}

test("what the definers accept, the spec accepts", () => {
  const { int, some, pick, list, maybe } = random(7);
  const name = () => pick(["a", "b-c", "d_e", "é", "名前", "it's", "x".repeat(28), "n1"]);
  const text = () => pick(["d", "d".repeat(100), "😀".repeat(50), ""]);
  const choices = (value: (i: number) => string | number) => list(0, 26, (i) => ({ name: some(0.99) ? `n${i}` : "n0", value: value(i) }));
  const anyOption = (): AnyOption => {
    let made: AnyOption;
    const description = some(0.95) ? "d" : text();
    switch (int(0, 5)) {
      case 0:
        made = option.string(description, maybe({ minLength: pick([-1, 0, 2.5, 10, 6001]), maxLength: pick([0, 5, 6000, 6001]) }, 0.2));
        if (some(0.3)) made = made.choices(choices((i) => (some(0.99) ? `v${i}` : pick(["", "v".repeat(101), 1]))) as never);
        break;
      case 1:
        made = option.integer(description, maybe({ min: pick([0, 1.5, -(2 ** 53), -(2 ** 60)]), max: pick([10, 2 ** 53, 2 ** 60]) }, 0.2));
        if (some(0.3)) made = made.choices(choices((i) => (some(0.99) ? i : pick([1.5, 2 ** 60, "1"]))) as never);
        break;
      case 2:
        made = option.number(description, maybe({ min: pick([1.5, Number.NaN]), max: pick([2.5, Number.POSITIVE_INFINITY]) }, 0.2));
        if (some(0.3)) made = made.choices(choices((i) => (some(0.99) ? i + 0.5 : pick([Number.NaN, "1"]))) as never);
        break;
      case 3:
        made = option.channel(description, maybe({ types: pick([[0], [5, 0], [0, 0], []]) }));
        break;
      default:
        made = pick([option.boolean, option.user, option.role, option.mentionable, option.attachment])(description);
    }
    if ([3, 4, 10].includes(made.spec.type) && !made.spec.choices && some(0.3)) made = made.autocomplete(() => []);
    return some(0.5) ? made.optional() : made;
  };
  const options = () => Object.fromEntries(list(0, pick([2, 5, 26]), (i) => [`${name()}${i}`, anyOption()]));
  const handler = () => "x";
  const topLevel = () =>
    maybe(
      {
        contexts: pick([["guild"], ["guild", "botDm"], ["guild", "guild"], []] as const),
        integrationTypes: pick([["guildInstall"], ["userInstall", "userInstall"], []] as const),
        defaultMemberPermissions: pick([null, "0", 8n, -1n, "admin"]),
        nsfw: true,
      },
      0.2,
    );
  const definition = () => {
    const sub = (key: string) => command({ name: key, description: "d", options: options(), handler });
    if (some(0.3)) return group({ name: name(), description: text(), ...topLevel(), subcommands: [sub("s1"), group({ name: "g", description: "g", subcommands: [sub("s2")] })] });
    if (some(0.2)) return userCommand({ name: pick(["High five", "a", "", "x".repeat(33)]), handler, ...topLevel() });
    return command({ name: name(), description: text(), options: options(), handler, ...topLevel() });
  };

  const bodies = [requestBody("/applications/{application_id}/commands", "put"), requestBody("/applications/{application_id}/guilds/{guild_id}/commands", "put")];
  const sync = { token: "", applicationId: "", scopes: {} };
  const result = tally();
  for (let i = 0; i < 4000; i++) {
    let sent: unknown;
    try {
      sent = targets(new App().command(definition()).definitions(), sync)[0]!.commands;
    } catch (error) {
      if (!(error instanceof AppConfigError || error instanceof SyncError)) throw error;
      continue;
    }
    sent = (JSON.parse(JSON.stringify(sent)) as Record<string, unknown>[]).map(asSpecified);
    for (const body of bodies) result.add(violations(body, sent), sent);
  }
  expect([...result.kinds]).toEqual([]);
  expect(result.accepted).toBeGreaterThan(1000);
});
