// Generated Handler Ids are in the buttons of messages already sent, so they are data: a build that
// gives an existing handler another id, or other captures, turns those buttons into "This message is
// outdated.". These were recorded from the compiler as first released. Never update them to make a
// change pass: the change is what is wrong.
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { transformHandlers } from "../src/transform.ts";

/** `id where [captures]` of each handler the module ships. */
const shipped = (code: string, file = "src/views.tsx") =>
  (transformHandlers(code, `/bot/${file}`, { root: "/bot", isGlobal: () => true })?.handlers ?? []).map((h) => `${h.id} ${h.where} [${h.captures.join(", ")}]`);

const ui = `import { Button, command, Modal, named, Row, StringSelect } from "composurejs"\n`;

describe("generated ids never change", () => {
  test.each(["examples/bot", "bots/composure"])("%s ships the handlers its lock lists", (bot) => {
    const root = fileURLToPath(new URL(`../../../${bot}/`, import.meta.url));
    const lock = JSON.parse(readFileSync(`${root}composure.handlers.json`, "utf8")) as Record<string, { where: string; captures: string[] }>;
    const found = globSync("src/**/*.{ts,tsx}", { cwd: root }).flatMap((file) => transformHandlers(readFileSync(root + file, "utf8"), root + file, { root })?.handlers ?? []);
    expect(Object.fromEntries(found.map(({ id, where, captures }) => [id, { where, captures }]))).toEqual(
      Object.fromEntries(Object.entries(lock).map(([id, { where, captures }]) => [id, { where, captures }])),
    );
  });

  test("props, loops, member chains, branches", () => {
    expect(
      shipped(`${ui}
        export const Pages = ({ page, item, items, owner }: Props) => (
          <Row>
            <Button onClick={(c) => <Pages page={page + 1} owner={owner} />}>next</Button>
            <Button onClick={() => <Pages page={page + 2} owner={owner} />}>skip</Button>
            <Button onClick={() => \`\${item.id} \${item.author.name} \${items.length} \${item.id.toUpperCase()}\`}>item</Button>
            <Button onClick={() => [item, item.id]}>whole</Button>
            {items.map((each, i) => each.ok && <Button onClick={page ? (c) => c.reply(each.id) : ((c) => c.reply(i)) as any}>each</Button>)}
            <Button onClick={owner && (() => "x")}>and</Button>
            <Button onClick={owner ?? (() => "y")}>or</Button>
            <StringSelect onSelect={(c, [first = page, ...rest]) => first} />
          </Row>
        )
        export function Loop({ n }) {
          const out = []
          for (const [k, v] of Object.entries(n.map)) out.push(<Button onClick={() => k + v} />)
          for (let i = 0; i < n; i++) { const double = i * 2; out.push(<Button onClick={() => double + i} />) }
          try { risky() } catch (e) { return <Button onClick={() => e.message} /> }
          return <Modal onSubmit={async (c, { why }) => { const { a, ...more } = await load(n); return why + a + more }} />
        }`),
    ).toEqual(
      expect.arrayContaining([
        "_1joNoLY src/views.tsx: Pages [page, owner]",
        "_4EkIYQG src/views.tsx: Pages [page, owner]",
        "_XNxGMYe src/views.tsx: Pages [item.id, item.author.name, items.length]",
        "_2xy79zA src/views.tsx: Pages [item]",
        "_ZwjmPi4 src/views.tsx: Pages [each.id]",
        "_OEcOX90 src/views.tsx: Pages [i]",
        "_iE8lEdS src/views.tsx: Pages []",
        "_JyiqLBj src/views.tsx: Pages []",
        "_BX06M9G src/views.tsx: Pages [page]",
        "_SxiuAxz src/views.tsx: Loop [k, v]",
        "_4dLFCZ- src/views.tsx: Loop [double, i]",
        "_BPHzE14 src/views.tsx: Loop [e.message]",
        "_fP-C2zW src/views.tsx: Loop [n]",
      ]),
    );
  });

  test("owners: commands, classes, default exports, module level, files", () => {
    const code = `${ui}
      const PREFIX = ">"
      export const ping = command({ name: "ping", handler: (c) => <Button onClick={(b) => b.reply(PREFIX + c.user.id + c.guildId)} /> })
      export class Shop { price = 3; render(n) { return <Button onClick={() => n} /> } static view = <Button onClick={() => "s"} /> }
      export const table = { "quoted-key": ({ x }) => <Button onClick={() => x} />, [computed()]: ({ x }) => <Button onClick={() => x} /> }
      export const shared = <Button onClick={() => "shared"} />
      export default function ({ y }) { return <Button onClick={() => y} /> }
      register(<Button onClick={() => "anonymous"} />)`;
    expect([...shipped(code), ...shipped(code, "src/deep/other.tsx")]).toEqual(
      expect.arrayContaining([
        "_x1YGydU src/views.tsx: ping.handler [c.user.id, c.guildId]",
        "_xpy6EVP src/views.tsx: Shop.render [n]",
        "_T8k4KNc src/views.tsx: Shop.view []",
        "_DlCAPT2 src/views.tsx: table.quoted-key [x]",
        "_m5VXXSj src/views.tsx: table [x]",
        "_9lD4zZ- src/views.tsx: shared []",
        "_4PC2JXt src/views.tsx: default [y]",
        "_3LoPp5W src/views.tsx: (module) []",
        "_9oVgyGj src/deep/other.tsx: ping.handler [c.user.id, c.guildId]",
        "_6QHayPF src/deep/other.tsx: Shop.render [n]",
        "_E2ajaXR src/deep/other.tsx: Shop.view []",
        "_9jnN5QT src/deep/other.tsx: table.quoted-key [x]",
        "_PhELnEr src/deep/other.tsx: table [x]",
        "_mARWMZ1 src/deep/other.tsx: shared []",
        "_7wK2t_s src/deep/other.tsx: default [y]",
        "_wI8ELK0 src/deep/other.tsx: (module) []",
      ]),
    );
  });

  test("named() counts as a position; nested handlers and references do too", () => {
    expect(
      shipped(`${ui}
        import * as cj from "composurejs"
        import { refresh } from "./refresh"
        function close() {}
        export const Menu = ({ user, role }) => (
          <Row>
            <Button onClick={() => "first"} />
            <Button onClick={named("toggle", () => role)} />
            <Button onClick={() => "after named"} />
            <Button onClick={refresh} />
            <Button onClick={close} />
            <Button onClick={() => <Modal onSubmit={(c) => <Button onClick={() => user.id + c.guildId} />} />} />
            <Button onClick={cj.named("ns", () => user.id)} />
            <Button onClick={() => "last"} />
          </Row>
        )`),
    ).toEqual(
      expect.arrayContaining([
        "_zZTVks7 src/views.tsx: Menu []",
        "toggle src/views.tsx: Menu [role]",
        "_aGtE1jS src/views.tsx: Menu []",
        "_USRHiva src/views.tsx: Menu []",
        "_BkzpAPL src/views.tsx: Menu []",
        "_8N7Ok0a src/views.tsx: Menu [user.id]",
        "_Xv_ZOXh src/views.tsx: Menu [user.id]",
        "_nafAhbx src/views.tsx: Menu [user.id, c.guildId]",
        "ns src/views.tsx: Menu [user.id]",
        "_GIpCagg src/views.tsx: Menu []",
      ]),
    );
  });

  test("local handlers count apart from the handlers around and inside them", () => {
    expect(
      shipped(`${ui}
        export const Tally = ({ n, owner }) => {
          const add = (c) => <Tally n={n + 1} owner={owner} />
          const held = named("held", () => n)
          if (n > 3) { const go = () => "a"; return <Button onClick={go} /> }
          if (n > 2) { const go = () => "b"; return <Row><Button onClick={() => "inline"} /><Button onClick={go} /></Row> }
          return <Row><Button onClick={add} /><Button onClick={() => n} /><Button onClick={add} /><Button onClick={reset} /><Button onClick={held} /></Row>
          function reset() { return <Row><Button onClick={() => n} /><Button onClick={() => owner} /></Row> }
        }
        export const Outer = ({ n }) => <Button onClick={() => { const inner = (c) => n; return <Button onClick={inner} /> }} />`),
    ).toEqual(
      expect.arrayContaining([
        "held src/views.tsx: Tally.held [n]",
        "_bFKBiGf src/views.tsx: Tally.go []",
        "_Ka3U30K src/views.tsx: Tally []",
        "_ggi3RPb src/views.tsx: Tally.go []",
        "_z3fBTC7 src/views.tsx: Tally.add [n, owner]",
        "_dZIA5Pq src/views.tsx: Tally [n]",
        "_c_2AqKm src/views.tsx: Tally.reset [n, owner]",
        "_Fgq_aD2 src/views.tsx: Tally.reset [n]",
        "_UuJji8k src/views.tsx: Tally.reset [owner]",
        "_-ZKXbaB src/views.tsx: Outer [n]",
        "__HiWbRu src/views.tsx: Outer.inner [n]",
      ]),
    );
  });

  test("handlers around a handler prop that is passed on", () => {
    expect(
      shipped(`${ui}
        const Fancy = ({ onClick, ...rest }) => <Row><Button onClick={onClick} {...rest} /><Button onClick={() => "own"} /></Row>
        const Plain = (props) => <Row><Button onClick={props.onClick} /><Button onClick={() => "own"} /></Row>
        export const V = ({ n }) => <Row><Fancy label="go" onClick={() => n} /><Fancy onConfirm={(c) => n} onClick={() => n} /><Button onClick={() => n} /></Row>`),
    ).toEqual(
      expect.arrayContaining([
        "_lhzD1T0 src/views.tsx: Fancy []",
        "_Dwdg2H0 src/views.tsx: Plain []",
        "_dZZXaFS src/views.tsx: V [n]",
        "_I52BHnl src/views.tsx: V [n]",
        "_sAtwMVz src/views.tsx: V [n]",
      ]),
    );
  });

  test("captures the first compiler took whole, or needlessly, keep their shape where they worked", () => {
    expect(
      shipped(`${ui}
        export const V = ({ text, kind, meta, user }) => (
          <Row>
            <Button onClick={() => { let n = 1; n += text.length; return n }} />
            <Button onClick={() => text!.length + (text as string).length} />
            <Button onClick={() => text!.toUpperCase()} />
            <Button onClick={(c) => { switch (c.x) { case 1: const kind = 2; return kind } }} />
            <Button onClick={(c) => { if (c.x) { var kind = 2 } return kind }} />
            <Button onClick={(c) => import.meta.env.DEV} />
            <Button onClick={() => user?.name ?? user?.nick} />
          </Row>
        )
        export const S = ({ n }) => {
          switch (n) {
            // This \`go\` was not found, so its click failed: it ships another id now, but still counts for the handler after it.
            case 1: const go = () => "x"; return <Row><Button onClick={go} /><Button onClick={() => "after"} /></Row>
            case 2: { const go = () => "y"; return <Row><Button onClick={go} /><Button onClick={() => "after"} /></Row> }
          }
        }`),
    ).toEqual(
      expect.arrayContaining([
        "_6b1KCbX src/views.tsx: V [text]",
        "_w-W3-P_ src/views.tsx: V [text]",
        "_wZFj_Mt src/views.tsx: V [text]",
        "_Nu2sgsA src/views.tsx: V [kind]",
        "_jeGctOh src/views.tsx: V [kind]",
        "_4hWca9i src/views.tsx: V [meta]",
        "_RMNhsQ_ src/views.tsx: V [user.name, user.nick]",
        "_5E4trVd src/views.tsx: S []",
        "_8_y6vZC src/views.tsx: S.go []",
        "_Ki22jPC src/views.tsx: S []",
      ]),
    );
  });

  test("functions on a component's own on* props, which shift none of the handlers above", () => {
    const handlers = (props: string) =>
      shipped(`${ui}
        import { Confirm } from "./confirm"
        import { refresh } from "./refresh"
        export const V = ({ n, owner }) => {
          const add = () => n
          return <Row><Confirm ${props} /><Button onClick={() => n} /><Button onClick={add} /><Button onClick={() => owner} /></Row>
        }`);
    const others = handlers("");
    expect(others).toHaveLength(3);
    const all = handlers(`onConfirm={() => n} onCancel={() => owner} onDone={refresh} onAdd={add}`);
    expect(all).toEqual([...others, "_SLEjyM0 src/views.tsx: V [n]", "_NrSfeuK src/views.tsx: V [owner]", "_SnpVNrY src/views.tsx: V []"]);
  });
});
