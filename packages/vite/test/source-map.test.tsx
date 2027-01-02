// Source maps of hoisted handlers: every token of a handler, and of what follows it, maps to where it
// was written, and a thrown error says so in a build and in `vite dev`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";
import { afterEach, describe, expect, test } from "vitest";
import { pathToFileURL } from "node:url";
import { App, Button, command, Row } from "composurejs";
import { answer, chatInput, recordLogs } from "composurejs/testing";
import { createServer, defaultServerConditions, type RunnableDevEnvironment } from "vite";
import composure from "../src/index.ts";
import { transformHandlers } from "../src/transform.ts";
import { type BuiltBot, Project } from "./project.ts";

/** `line:column`, from 1, of the only `text` in `code`. */
function place(code: string, text: string): string {
  const at = code.indexOf(text);
  expect([text, code.indexOf(text, at + 1)]).toEqual([text, -1]);
  const before = code.slice(0, at).split("\n");
  return `${before.length}:${before.at(-1)!.length + 1}`;
}

const bot = `export { app, logs } from "./src/app.tsx"\nexport { answer, chatInput, component } from "composurejs/testing"`;
const source = `import { App, Button, command, named, Row } from "composurejs"
import { recordLogs } from "composurejs/testing"

const Panel = ({ n }: { n: number }) => {
  const local = () => {
    const LOCAL_A = n
    throw new Error("in local " + LOCAL_A)
  }
  return (<>
    <Row>
      <Button
        onClick={() => {
          const INLINE_A = n + 1
          throw new Error("in inline " + INLINE_A)
        }}
      >
        inline
      </Button>
      <Button onClick={local}>local</Button>
      <Button onClick={named("fixed", () => { throw new Error("in named " + n) })}>named</Button>
      <Button onClick={() => <Row><Button onClick={() => { throw new Error("in nested " + n) }}>in</Button></Row>}>outer</Button>
    </Row>
    <Row>
      <Button onClick={declared}>declared</Button>
      <Button onClick={() => after(n)}>after</Button>
    </Row>
  </>)
  function declared() { throw new Error("in declared " + n) }
}

function after(n: number): string {
  throw new Error("in after " + n)
}
export const { logger, entries: logs } = recordLogs()
export const app = new App({ logger }).command(command({ name: "p", description: "P", handler: () => <Panel n={1} /> }))
`;

/** Each button, and the error its click throws. */
const thrown = { inline: "in inline", local: "in local", named: "in named", declared: "in declared", after: "in after" };
const labels = Object.keys(thrown) as (keyof typeof thrown)[];
/** The first place in the App a stack names. */
const where = (stack: string) => /app\.tsx:\d+:\d+/.exec(stack)?.[0];
const position = (label: keyof typeof thrown) => place(source, `new Error("${thrown[label]}`);

type LoggedBot = BuiltBot & { logs: { error?: Error }[] };
let project: Project;
afterEach(() => project?.remove());

/** The stack of the error clicking each button logs. */
async function stacksOf(bot: LoggedBot, labels: string[]): Promise<Record<string, string>> {
  const stacks: Record<string, string> = {};
  for (const label of labels) {
    const shown = await bot.answer(bot.app, bot.chatInput("p"));
    await bot.answer(bot.app, shown.click(label));
    stacks[label] = bot.logs.pop()!.error!.stack!;
  }
  return stacks;
}

describe("source maps", () => {
  test("every token of a handler, its copy in place and what follows maps to where it was written", () => {
    const { code, map } = transformHandlers(source, "/bot/src/app.tsx", { root: "/bot" })!;
    const sourceMap = new SourceMap(JSON.parse(map.toString()) as SourceMapPayload);
    const lines = code.split("\n");
    const tokens = [
      "LOCAL_A = n",
      "INLINE_A = n",
      ...Object.values(thrown).map((says) => `new Error("${says}`),
      "after(n: number)",
      "export const app",
      "<Row><Button",
      "inline\n",
    ];
    for (const token of tokens) {
      const first = token.split("\n")[0]!;
      // A local handler is in the output twice: hoisted, and where it was.
      const found = lines.flatMap((line, i) => {
        const column = line.indexOf(first);
        return column < 0 || (token.endsWith("\n") && line.trim() !== first) ? [] : [sourceMap.findEntry(i, column) as { originalLine: number; originalColumn: number }];
      });
      expect(found.length).toBeGreaterThan(0);
      for (const entry of found) expect([token, `${entry.originalLine + 1}:${entry.originalColumn + 1}`]).toEqual([token, place(source, token)]);
    }
  });

  test("an error in a built handler, or in a function after it, has its line and column", async () => {
    project = new Project({ "src/app.tsx": source, "bot.ts": bot });
    const { out } = await project.build();
    // In a process of its own, as it is deployed: Vitest maps stacks itself.
    project.write({
      "run.mjs": `import * as bot from ${JSON.stringify(pathToFileURL(out).href)}\n${stacksOf}\nconsole.log(JSON.stringify(await stacksOf(bot, ${JSON.stringify(Object.keys(thrown))})))`,
    });
    const stacks = JSON.parse(execFileSync(process.execPath, ["--enable-source-maps", `${project.dir}run.mjs`], { encoding: "utf8" })) as Record<string, string>;
    for (const label of labels) expect([label, where(stacks[label]!)]).toEqual([label, `app.tsx:${position(label)}`]);
  });

  test("an error in vite dev has its line and column", async () => {
    project = new Project({ "src/app.tsx": source, "bot.ts": bot });
    const server = await createServer({
      root: project.dir,
      configFile: false,
      logLevel: "silent",
      plugins: [composure({ placement: false, handlerLock: false })],
      appType: "custom",
      ssr: { noExternal: true, resolve: { conditions: ["@composurejs/source", ...defaultServerConditions] } },
      server: { middlewareMode: true, ws: false, watch: null },
    });
    try {
      // As `server()` serves the App.
      const stacks = await stacksOf(await (server.environments.ssr as RunnableDevEnvironment).runner.import<LoggedBot>("/bot.ts"), labels);
      for (const label of labels) {
        const error = Object.assign(new Error(), { stack: stacks[label]! });
        server.ssrFixStacktrace(error);
        expect([label, where(error.stack)]).toEqual([label, `app.tsx:${position(label)}`]);
      }
    } finally {
      await server.close();
    }
  });

  test("an error under Vitest has its line and column", async () => {
    const Panel = ({ n }: { n: number }) => (
      <Row>
        <Button
          onClick={() => {
            throw new Error(`here ${n}`);
          }}
        >
          throw
        </Button>
      </Row>
    );
    const { logger, entries } = recordLogs();
    const app = new App({ logger }).command(command({ name: "p", description: "P", handler: () => <Panel n={1} /> }));
    await answer(app, (await answer(app, chatInput("p"))).click("throw"));
    const file = readFileSync(new URL(import.meta.url), "utf8");
    expect((entries[0]!.error as Error).stack).toContain(`source-map.test.tsx:${place(file, ["new Error(", "here"].join("`"))}`);
  });
});
