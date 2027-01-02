// The starter templates: one generator, so the three targets share their App, tests and docs and
// differ only where the platform does. CI generates each and runs its typecheck, tests and build
// (scripts/check-templates.mjs).

export type Template = "cloudflare" | "node" | "bun";

export const TEMPLATES: Record<Template, { label: string; hint: string }> = {
  cloudflare: { label: "Cloudflare Workers", hint: "vite dev on workerd, wrangler deploy" },
  node: { label: "Node", hint: "one self-contained dist/index.js" },
  bun: { label: "Bun", hint: "one self-contained dist/index.js for bun" },
};

/** Versions the generated package.json depends on. */
export interface Versions {
  composurejs: string;
  vite: string;
  cli: string;
  vitePlugin: string;
}

/** The Dev Loop's ids, written literally into `vite.config.ts`'s `dev` (ADR 0031). */
export interface DevIds {
  /** The Dev Application's id. */
  application?: string;
  /** dev Sync's guild id. */
  guild?: string;
}

/** The package managers a bot can be created with, and how each runs a dependency's command. */
const EXEC = { npm: "npx", pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" } as const;
export type PackageManager = keyof typeof EXEC;

/** The package manager that ran us, from `npm_config_user_agent` (`pnpm/12.8.0 node/..`); npm when it is none of ours. */
export function packageManagerOf(userAgent: string | undefined): PackageManager {
  const name = userAgent?.split("/")[0] ?? "";
  return name in EXEC ? (name as PackageManager) : "npm";
}

/** A package script's command. Always with `run`: `pnpm deploy`, `bun test` and `bun build` are commands of their own. */
export const runScript = (pm: PackageManager, script: string) => `${pm} run ${script}`;

/** The link that adds an application's bot and its Commands to a server. */
export const installLink = (applicationId: string) => `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot+applications.commands`;

export type Files = Record<string, string>;

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Every file of a new bot named `name` for `template`; its texts give `pm`'s commands. */
export function generate(template: Template, name: string, versions: Versions, dev: DevIds = {}, pm: PackageManager = "npm"): Files {
  const files: Files = {
    "package.json": json(packageJson(template, name, versions)),
    "tsconfig.json": json({
      compilerOptions: {
        target: "es2023",
        module: "preserve",
        moduleResolution: "bundler",
        lib: ["es2023", "dom", "dom.iterable"],
        types: template === "cloudflare" ? [] : ["node"],
        jsx: "react-jsx",
        jsxImportSource: "composurejs",
        strict: true,
        noUncheckedIndexedAccess: true,
        verbatimModuleSyntax: true,
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        skipLibCheck: true,
        noEmit: true,
      },
      // worker-configuration.d.ts: what `wrangler types` writes.
      include: ["src", "test", "*.config.ts", ...(template === "cloudflare" ? ["worker-configuration.d.ts"] : [])],
    }),
    "vite.config.ts": viteConfig(template, dev),
    "vitest.config.ts": `// Tests compile Inline Handlers like the build, without the platform plugins.
import composure from "@composurejs/vite"
import { defineConfig } from "vitest/config"

export default defineConfig({ plugins: [composure()] })
`,
    "src/app.tsx": app(template, pm),
    "src/counter.tsx": COUNTER,
    "test/app.test.ts": TEST,
    ".gitignore": ["node_modules/", "dist/", ".env", ".env.*", "!.env.example", ".dev.vars*", ".wrangler/", ""].join("\n"),
    ".env.example": envExample(template, pm),
    "README.md": readme(template, name, dev, pm),
    ...entry(template, name),
  };
  return files;
}

function packageJson(template: Template, name: string, v: Versions) {
  const scripts: Record<string, string> = {
    dev: "vite",
    build: "vite build",
    test: "vitest run",
    typecheck: "tsc",
    sync: "composure sync",
  };
  // start reads production's secrets only: bun would otherwise load .env.local too.
  if (template === "cloudflare") scripts.deploy = "vite build && wrangler deploy";
  else scripts.start = template === "node" ? "node --env-file-if-exists=.env.production.local dist/index.js" : "bun --env-file=.env.production.local dist/index.js";

  const devDependencies: Record<string, string> = {
    "@composurejs/cli": v.cli,
    "@composurejs/vite": v.vitePlugin,
    typescript: "^7.0.2",
    vite: v.vite,
    vitest: "^5.0.5",
  };
  if (template === "cloudflare") Object.assign(devDependencies, { "@cloudflare/vite-plugin": "^1.64.0", wrangler: "^4.151.3" });
  else devDependencies["@types/node"] = "^26.6.5";
  const dependencies: Record<string, string> = { composurejs: v.composurejs };
  return { name, private: true, type: "module", scripts, dependencies, devDependencies };
}

const DEV_COMMENT = `  // dev: the Dev Loop in \`vite dev\`. application: your Dev Application's id, whose Interactions
  // Endpoint URL is pointed at the tunnel. guild: the test server Commands sync to on every change.`;

function composureCall(dev: DevIds): string {
  const fields = (["application", "guild"] as const).filter((key) => dev[key]).map((key) => `${key}: ${JSON.stringify(dev[key])}`);
  return `composure({ dev: ${fields.length > 0 ? `{ ${fields.join(", ")} }` : "{}"} })`;
}

function viteConfig(template: Template, dev: DevIds): string {
  if (template === "cloudflare") {
    return `// vite dev: the bot on workerd, with the Dev Loop (tunnel, dev Sync). vite build: dist/, for wrangler deploy.
import { cloudflare } from "@cloudflare/vite-plugin"
import composure from "@composurejs/vite"
import { defineConfig } from "vite"

export default defineConfig({
${DEV_COMMENT}
  plugins: [${composureCall(dev)}, cloudflare()],
  // Bundle size is cold-start time on Workers.
  build: { minify: true },
})
`;
  }
  return `// vite dev: the bot with the Dev Loop (tunnel, dev Sync). vite build: one self-contained dist/index.js
// serving src/app.tsx. For a server of your own, write it and pass server({ entry: "src/server.ts" }).
import composure, { server } from "@composurejs/vite"
import { defineConfig } from "vite"

export default defineConfig({
${DEV_COMMENT}
  plugins: [${composureCall(dev)}, server()],
})
`;
}

function entry(template: Template, name: string): Files {
  // node and bun: the plugin builds the Default Server around src/app.tsx.
  if (template !== "cloudflare") return {};
  return {
    "src/worker.ts": `// Workers calls fetch(request, env, ctx): the App fits as is.
import { app } from "./app.tsx"

export default app
`,
    "wrangler.jsonc": json({
      $schema: "node_modules/wrangler/config-schema.json",
      name,
      main: "src/worker.ts",
      compatibility_date: "2026-10-01",
      observability: { enabled: true },
    }),
    "pnpm-workspace.yaml": PNPM_WORKSPACE,
  };
}

// pnpm runs a dependency's install script only when it is allowed, and since pnpm 11 an install
// with one left undecided fails. Only Workers has any: wrangler and @cloudflare/vite-plugin bring
// them. npm and bun ignore the file, as long as it has no `packages`: bun copies those into
// package.json as `workspaces`. (pnpm 9, past its end of life, refuses the file without `packages`.)
const PNPM_WORKSPACE = `# Read by pnpm only: the dependencies whose install scripts may run. Both fetch or check the binary
# for your platform (workerd runs the Worker in vite dev, esbuild bundles for wrangler).
allowBuilds:
  esbuild: true
  workerd: true
`;

/** How to type `c.env`, as a comment to uncomment. */
const BINDINGS: Record<"worker" | "server", (pm: PackageManager) => string> = {
  worker: (pm) => `// c.env holds the Worker's bindings and secrets. To type it, add a binding to wrangler.jsonc, run
// \`${EXEC[pm]} wrangler types\` (and again when the bindings change), and define the Commands that
// use it with a factory:
//
//   import { createFactory } from "composurejs"
//   const bot = createFactory<{ Bindings: Env }>()
//
//   export const hits = bot.command({
//     name: "hits",
//     description: "Count this command's uses",
//     handler: async (c) => {
//       const hits = Number(await c.env.KV.get("hits")) + 1
//       await c.env.KV.put("hits", String(hits))
//       return \`Used \${hits} times\`
//     },
//   })
//
// Then start the App with new App<{ Bindings: Env }>().
`,
  server: () => `// c.env is process.env. To type the variables the bot reads, define the Commands that use them with a
// factory:
//
//   import { createFactory } from "composurejs"
//   const bot = createFactory<{ Bindings: { GREETING: string } }>()
//
//   export const hello = bot.command({ name: "hello", description: "Say hello", handler: (c) => c.env.GREETING })
//
// Then start the App with new App<{ Bindings: { GREETING: string } }>().
`,
};

const app = (template: Template, pm: PackageManager) => `import { App, command, option } from "composurejs"
import { counter } from "./counter.tsx"

${BINDINGS[template === "cloudflare" ? "worker" : "server"](pm)}
export const ping = command({
  name: "ping",
  description: "Check the bot is alive",
  handler: () => "Pong!",
})

export const greet = command({
  name: "greet",
  description: "Greet someone",
  options: { user: option.user("Who to greet") },
  handler: (c, { user }) => \`\${c.user.username} waves at \${user.displayName} 👋\`,
})

export const app = new App().command(ping).command(greet).command(counter)
`;

const COUNTER = `// Write the click where the button is: returned markup updates the message, and what the
// handler reads (count, owner) travels in the button's custom_id.
import { Button, command, Container, Row, Text } from "composurejs"

export const Counter = ({ count, owner }: { count: number; owner: string }) => (
  <Container accentColor={0x5865f2}>
    <Text>## Count: {count}</Text>
    <Row>
      <Button style="primary" onClick={(c) => (c.user.id === owner ? <Counter count={count + 1} owner={owner} /> : c.ephemeral("Not your counter"))}>
        +1
      </Button>
      <Button onClick={(c) => (c.user.id === owner ? <Counter count={0} owner={owner} /> : c.ephemeral("Not your counter"))}>Reset</Button>
    </Row>
  </Container>
)

export const counter = command({
  name: "counter",
  description: "A counter only you can press",
  handler: (c) => <Counter count={0} owner={c.user.id} />,
})
`;

const TEST = `import { expect, test } from "vitest"
import { answer, chatInput } from "composurejs/testing"
import { app } from "../src/app.tsx"

test("the App is valid", () => {
  app.check()
})

test("/ping answers", async () => {
  expect((await answer(app, chatInput("ping"))).text).toBe("Pong!")
})

test("/greet greets the user it is given", async () => {
  expect((await answer(app, chatInput("greet").user("user", { id: "2", username: "bob", global_name: "Bob" }))).text).toBe("alice waves at Bob 👋")
})

test("/counter updates in place for its owner", async () => {
  const first = await answer(app, chatInput("counter"))
  const second = await answer(app, first.click("+1"))
  expect([second.type, second.text]).toEqual([7, "## Count: 1"])
  const stranger = await answer(app, second.click("+1").by({ id: "2" }))
  expect([stranger.text, stranger.isEphemeral]).toEqual(["Not your counter", true])
})
`;

// Vite (and, for Workers, @cloudflare/vite-plugin) loads .env.local in `vite dev`; `composure sync`
// reads .env.production.local over it (ADR 0031).
const envExample = (template: Template, pm: PackageManager) => `# Copy to .env.local for your Dev Application (read by \`${runScript(pm, "dev")}\`) and to
# .env.production.local for production (read by \`${runScript(pm, "sync")}\`${template === "cloudflare" ? "" : ` and \`${runScript(pm, "start")}\``}), then fill each in.
# Never commit them.
# Developer Portal → General Information → Public Key.
DISCORD_PUBLIC_KEY=
# Developer Portal → Bot → Token. Used by c.bot, \`composure sync\` and the Dev Loop.
DISCORD_TOKEN=
# Optional, .env.local only: a named Cloudflare Tunnel's token, for dev: { tunnel: { name, hostname } }
# in vite.config.ts. Without it \`${runScript(pm, "dev")}\` opens a quick tunnel.
# CLOUDFLARE_TUNNEL_TOKEN=
`;

function readme(template: Template, name: string, dev: DevIds, pm: PackageManager): string {
  const run = (script: string) => runScript(pm, script);
  const exec = EXEC[pm];
  const numbered = (steps: string[]) => steps.map((step, i) => `${i + 1}. ${step}`).join("\n");
  return `# ${name}

A Discord bot built with [composurejs](https://github.com/BlueFrog130/composure-js) on ${TEMPLATES[template].label}.

## Develop

1. Create an application for development, your **Dev Application**, in the [Developer Portal](https://discord.com/developers/applications). Keep it separate from the one you deploy. Add its bot to a test server by opening this link${dev.application ? "" : " with its Application ID"}:

   ${dev.application ? `<${installLink(dev.application)}>` : `\`${installLink("<Application ID>")}\``}
2. \`cp .env.example .env.local\` and fill it in with the Dev Application's public key and bot token.
3. In \`vite.config.ts\`, \`dev\` holds the Dev Application's id and your test server's (the dev guild's) id. If you skipped those questions, fill them in:

   \`\`\`ts
   composure({ dev: { application: "<id>", guild: "<id>" } })
   \`\`\`

   \`application\`: Developer Portal → General Information → Application ID. \`guild\`: turn on Developer Mode in Discord, right-click the server → Copy Server ID. They are ids, not secrets: commit them. Without \`application\`, \`${run("dev")}\` prints the URL to set by hand; without \`guild\`, Commands are not synced in dev.
4. \`${run("dev")}\`: serves the bot, opens a tunnel, points the Dev Application's Interactions Endpoint URL at it, and syncs Commands to the dev guild on every change.
5. Type \`/ping\` in your test server. No answer? \`${exec} composure doctor --mode development\` checks the setup and says what to fix.

\`${run("test")}\` runs the tests; they never reach Discord. \`${run("typecheck")}\` checks the types.

## Deploy

The first time, in this order:

${numbered(deploySteps(template, name, pm))}

No answer? \`${exec} composure doctor\` checks production's setup and says what to fix.${template === "cloudflare" ? ` \`${exec} wrangler tail\` shows the Worker's log.` : ""}

After that, ${template === "cloudflare" ? `\`${run("deploy")}\` deploys a change` : `\`${run("build")}\` and restart the server to deploy a change`}. Run \`${run("sync")}\` too when Commands changed.

\`${run("build")}\` writes \`composure.handlers.json\`, the handler ids your buttons use: commit it. A build in CI fails when a change would make buttons already sent answer "This message is outdated.".
`;
}

/** The first deploy, from no production application to an answering \`/ping\`. */
function deploySteps(template: Template, name: string, pm: PackageManager): string[] {
  const run = (script: string) => runScript(pm, script);
  const exec = EXEC[pm];
  const host = template === "cloudflare" ? `https://${name}.<your subdomain>.workers.dev` : "https://<your host>";
  const platform =
    template === "cloudflare"
      ? [
          `\`${exec} wrangler login\` signs in to Cloudflare; a free account is enough.`,
          `\`${exec} wrangler secret bulk .env.production.local\` gives the Worker both secrets. Say yes when it asks to create the Worker. Run it again when a secret changes.`,
          `\`${run("deploy")}\` builds and deploys, and prints the Worker's URL: \`${host}\`.`,
        ]
      : [
          `\`${run("build")}\` writes the whole bot to \`dist/index.js\`, dependencies included.`,
          `Put \`package.json\`, \`dist/\` and \`.env.production.local\` on your server and \`${run("start")}\` there. If your host has its own settings for environment variables, set the two there instead of sending the file. The bot listens on \`PORT\`, or 3000, and answers \`GET /health\`.`,
          "Discord only calls an https URL: use the one your host gives you, or put a reverse proxy with a certificate (Caddy, nginx) in front of that port.",
        ];
  return [
    "Create the production application in the [Developer Portal](https://discord.com/developers/applications), next to the Dev Application.",
    `\`cp .env.example .env.production.local\` and fill it in with the production application's public key and bot token.${template === "cloudflare" ? " The commands below read it; the Worker never does." : ""}`,
    ...platform,
    `\`${exec} composure endpoint ${host}/interactions\` tells Discord where the bot is: it shows the application and sets its Interactions Endpoint URL once you confirm. The bot must be running, because Discord checks.`,
    `Add the bot to a server by opening this link with the production Application ID:\n\n   \`${installLink("<Application ID>")}\``,
    `\`${run("sync")}\` shows how Discord's Commands differ from the code, and makes them match once you confirm.`,
    "Type `/ping`.",
  ];
}
