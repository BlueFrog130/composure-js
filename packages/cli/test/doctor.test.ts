// `composure doctor` and `composure endpoint` in a throwaway project, with its env files; Discord
// answers by route and the UI is recorded. No line shown may hold the token.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { main } from "../src/cli.ts";
import { recordingUi } from "../src/ui.ts";

const APP_ID = "1052322265397739523";
const OTHER_APP = "1100146565504565411";
const GUILD = "798662131062931547";
const TOKEN = "the-secret-bot-token";
const KEY = "a".repeat(64);
const ENDPOINT = "https://bot.example.com/interactions";

let root: string;
beforeEach(() => {
  // In the package, so the project finds @composurejs/vite.
  mkdirSync(new URL("./.tmp/", import.meta.url), { recursive: true });
  root = mkdtempSync(fileURLToPath(new URL("./.tmp/doctor-", import.meta.url)));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A project that is set up right, for production and with a Dev Application, but for `changes`. Undefined leaves a file out. */
function project(changes: Record<string, string | undefined> = {}) {
  const files: Record<string, string | undefined> = {
    "src/app.ts": `import { App, command } from "composurejs"\nexport const app = new App().command(command({ name: "ping", description: "Pong", handler: () => "Pong!" }))\n`,
    "vite.config.ts": config(`{ application: "${OTHER_APP}", guild: "${GUILD}" }`),
    ".env.production.local": `DISCORD_PUBLIC_KEY=${KEY}\nDISCORD_TOKEN=${TOKEN}\n`,
    ...changes,
  };
  for (const [name, content] of Object.entries(files)) {
    if (content === undefined) continue;
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
}
const config = (dev: string) => `import composure from "@composurejs/vite"\nexport default { plugins: [composure({ dev: ${dev} })] }\n`;

interface Discord {
  me?: Record<string, unknown>;
  /** Answers instead of the usual reply, by method and path. */
  answers?: Record<string, () => Response>;
}

async function run(args: string[], { me, answers = {} }: Discord = {}, { env = {}, confirm }: { env?: Record<string, string>; confirm?: boolean } = {}) {
  const ui = recordingUi(confirm);
  const requests: { route: string; body?: unknown }[] = [];
  const out: string[] = [];
  const transport = async (request: Request) => {
    const route = `${request.method} ${new URL(request.url).pathname.replace("/api/v10", "")}`;
    requests.push({ route, ...(request.method === "PATCH" && { body: await request.json() }) });
    const answer = answers[route];
    if (answer) return answer();
    if (route.endsWith("/applications/@me")) return Response.json({ id: APP_ID, name: "Mist", verify_key: KEY, interactions_endpoint_url: ENDPOINT, ...me });
    return Response.json([]);
  };
  const status = await main([...args, "--root", root], { env, ui, out: (t) => out.push(t), err: (t) => out.push(t), transport });
  const text = [...ui.lines, ...out].join("\n");
  expect(text).not.toContain(TOKEN);
  return { status, text, lines: ui.lines, requests };
}
const problems = (lines: string[]) => lines.filter((line) => line.startsWith("error: "));
const warnings = (lines: string[]) => lines.filter((line) => line.startsWith("warn: "));
const unauthorized = () => Response.json({ code: 0, message: "401: Unauthorized" }, { status: 401 });
const missingAccess = () => Response.json({ code: 50001, message: "Missing Access" }, { status: 403 });

describe("composure doctor", { timeout: 30_000 }, () => {
  test("a bot set up right: every check, no change at Discord, exit 0", async () => {
    project({ ".env.production.local": `DISCORD_PUBLIC_KEY=${KEY}\nDISCORD_TOKEN=${TOKEN}\nCOMPOSURE_SCOPE_DEV=${GUILD}\n` });
    const { status, lines, requests } = await run(["doctor"]);
    expect(lines).toEqual([
      "intro: composure doctor",
      `ok: DISCORD_TOKEN (.env.production.local) is Mist's, application ${APP_ID}`,
      "ok: DISCORD_PUBLIC_KEY (.env.production.local) is Mist's",
      `ok: Commands can be synced to server ${GUILD}`,
      `ok: Interactions Endpoint URL: ${ENDPOINT}`,
      "ok: src/app.ts loads: 1 Command",
      "outro: No problems found.",
    ]);
    expect(status).toBe(0);
    expect(requests.map((r) => r.route)).toEqual(["GET /applications/@me", `GET /applications/${APP_ID}/guilds/${GUILD}/commands`]);
  });

  test("the Dev Application's setup: --mode development", async () => {
    project({ ".env.local": `DISCORD_PUBLIC_KEY=${KEY}\nDISCORD_TOKEN=${TOKEN}\n`, "vite.config.ts": config(`{ application: "${APP_ID}", guild: "${GUILD}" }`) });
    const { status, lines } = await run(["doctor", "--mode", "development"], { me: { interactions_endpoint_url: null } });
    expect(lines).toContain(`ok: DISCORD_TOKEN (.env.local) is Mist's, application ${APP_ID}`);
    expect(lines).toContain(`ok: Commands can be synced to server ${GUILD}`);
    expect(warnings(lines)).toEqual(["warn: Mist has no Interactions Endpoint URL yet: vite dev sets it."]);
    expect(status).toBe(0);
  });

  test("no env file: the token and the key are missing, each with where to get it", async () => {
    project({ ".env.production.local": undefined });
    const { status, lines, requests } = await run(["doctor"]);
    expect(problems(lines)).toEqual([
      "error: DISCORD_TOKEN is not set.\nPut it in .env.production.local: Developer Portal → Bot → Reset Token.",
      "error: DISCORD_PUBLIC_KEY is not set.\nPut it in .env.production.local: Developer Portal → General Information → Public Key.",
    ]);
    expect([status, lines.at(-1), requests]).toEqual([1, "fail: 2 problems found.", []]);
  });

  test("a token Discord rejects", async () => {
    project();
    const { status, lines } = await run(["doctor"], { answers: { "GET /applications/@me": unauthorized } });
    expect(problems(lines)).toEqual(["error: Discord rejected DISCORD_TOKEN (.env.production.local).\nReset it (Developer Portal → Bot → Reset Token) and update it there."]);
    expect([status, lines.at(-1)]).toEqual([1, "fail: 1 problem found."]);
  });

  test("Discord out of reach", async () => {
    project();
    const down = () => {
      throw new TypeError("fetch failed");
    };
    const { status, lines } = await run(["doctor"], { answers: { "GET /applications/@me": down } });
    expect(problems(lines)).toEqual([expect.stringMatching(/^error: Discord could not say whose DISCORD_TOKEN is: .*\nCheck the network/s)]);
    expect(status).toBe(1);
  });

  test("a missing key, a malformed one (never repeated: it may be the token) and another application's", async () => {
    project({ ".env.production.local": `DISCORD_TOKEN=${TOKEN}\n` });
    const missing = await run(["doctor"]);
    expect(problems(missing.lines)).toEqual([`error: DISCORD_PUBLIC_KEY is not set.\nAdd to .env.production.local: DISCORD_PUBLIC_KEY=${KEY}`]);

    project({ ".env.production.local": `DISCORD_TOKEN=${TOKEN}\nDISCORD_PUBLIC_KEY=${TOKEN}\n` });
    const malformed = await run(["doctor"]);
    expect(problems(malformed.lines)).toEqual([
      expect.stringMatching(new RegExp(`^error: DISCORD_PUBLIC_KEY is not a public key: .*\\(in \\.env\\.production\\.local\\)\nSet it to application ${APP_ID}'s: ${KEY}$`)),
    ]);

    project({ ".env.production.local": `DISCORD_TOKEN=${TOKEN}\n` });
    const other = await run(["doctor"], {}, { env: { DISCORD_PUBLIC_KEY: "b".repeat(64) } });
    expect(problems(other.lines)).toEqual([
      expect.stringContaining("DISCORD_PUBLIC_KEY (the environment) is not the public key of Mist, whose token is DISCORD_TOKEN (.env.production.local)"),
    ]);
    expect([missing.status, malformed.status, other.status]).toEqual([1, 1, 1]);
  });

  test("a Worker's key is a secret of the deployed Worker: missing here, it is a warning with its value", async () => {
    project({ ".env.production.local": `DISCORD_TOKEN=${TOKEN}\n`, "wrangler.jsonc": "{}" });
    const { status, lines } = await run(["doctor"]);
    expect(warnings(lines)).toEqual([expect.stringContaining(`wrangler secret put DISCORD_PUBLIC_KEY): Mist's is ${KEY}`)]);
    expect(status).toBe(0);
  });

  test("a server the bot is not in, with the link that adds it", async () => {
    project();
    const { status, lines } = await run(["doctor", "--guild", GUILD], { answers: { [`GET /applications/${APP_ID}/guilds/${GUILD}/commands`]: missingAccess } });
    expect(problems(lines)).toEqual([expect.stringContaining(`The bot is not in server ${GUILD}`)]);
    expect(problems(lines)[0]).toContain(`https://discord.com/oauth2/authorize?client_id=${APP_ID}&scope=bot+applications.commands&guild_id=${GUILD}`);
    expect(status).toBe(1);
  });

  test("ids that are not server ids, in the Vite config and in a scope", async () => {
    project({
      ".env.local": `DISCORD_PUBLIC_KEY=${KEY}\nDISCORD_TOKEN=${TOKEN}\nCOMPOSURE_SCOPE_DEV=mine\n`,
      "vite.config.ts": config(`{ application: "${APP_ID}", guild: "my server" }`),
    });
    const { status, lines } = await run(["doctor", "--mode", "development"]);
    expect(problems(lines)).toEqual([
      expect.stringContaining(`COMPOSURE_SCOPE_DEV: "mine" is not a guild id`),
      expect.stringContaining(`dev.guild "my server" is not a server id.`),
    ]);
    expect(status).toBe(1);
  });

  test("no endpoint, or a tunnel's that vite dev left", async () => {
    project();
    const none = await run(["doctor"], { me: { interactions_endpoint_url: null } });
    expect(problems(none.lines)).toEqual([
      "error: Mist has no Interactions Endpoint URL, so Discord sends the bot nothing.\nOnce the bot is deployed: composure endpoint https://<its host>/interactions",
    ]);
    const tunnel = await run(["doctor"], { me: { interactions_endpoint_url: "https://some-words.trycloudflare.com/interactions" } });
    expect(problems(tunnel.lines)).toEqual([expect.stringContaining("is a tunnel vite dev opened")]);
    expect([none.status, tunnel.status]).toEqual([1, 1]);
  });

  test("tokens of the wrong application", async () => {
    project({ ".env.local": `DISCORD_PUBLIC_KEY=${KEY}\nDISCORD_TOKEN=${TOKEN}\nDISCORD_APPLICATION_ID=${OTHER_APP}\n` });
    const dev = await run(["doctor", "--mode", "development"]);
    expect(problems(dev.lines)).toEqual([
      expect.stringContaining(`DISCORD_APPLICATION_ID (${OTHER_APP}) is not the token's application (${APP_ID}).`),
      expect.stringContaining(`dev.application (${OTHER_APP}) in the Vite config is not the token's application (${APP_ID}).`),
    ]);
    expect(dev.status).toBe(1);

    rmSync(join(root, ".env.local"));
    project({ "vite.config.ts": config(`{ application: "${APP_ID}" }`) });
    const production = await run(["doctor"]);
    expect(warnings(production.lines)).toEqual(["warn: This is production, but the token is the Dev Application's (dev.application in the Vite config)."]);
    expect(production.status).toBe(0);
  });

  test("env files in the wrong place", async () => {
    project({
      ".env.production.local": undefined,
      ".env.local": `DISCORD_PUBLIC_KEY=${KEY}\nDISCORD_TOKEN=${TOKEN}\n`,
      ".env": "DISCORD_TOKEN=another-token\n",
      ".dev.vars": "A=1\n",
      "wrangler.jsonc": "{}",
    });
    const production = await run(["doctor"]);
    expect(warnings(production.lines)).toEqual([expect.stringContaining("DISCORD_TOKEN comes from .env.local"), expect.stringContaining(".env sets DISCORD_TOKEN")]);
    const dev = await run(["doctor", "--mode", "development"]);
    expect(warnings(dev.lines)).toContainEqual(expect.stringContaining("The Worker reads .dev.vars"));
    expect(dev.text + production.text).not.toContain("another-token");
  });

  test("an App that does not load, and a missing one", async () => {
    project({ "src/app.ts": `throw new Error("no database")` });
    const broken = await run(["doctor"]);
    expect(problems(broken.lines)).toEqual([expect.stringMatching(/^error: The App in src\/app\.ts does not load: .*no database/)]);
    const missing = await run(["doctor", "--app", "src/bot.ts"]);
    expect(problems(missing.lines)).toEqual([expect.stringContaining("The App in src/bot.ts does not load: src/bot.ts does not exist")]);
    expect([broken.status, missing.status]).toEqual([1, 1]);
  });
});

describe("composure endpoint", () => {
  const url = "https://new.example.com/interactions";
  const patches = (requests: { route: string; body?: unknown }[]) => requests.filter((r) => r.route.startsWith("PATCH"));

  test("shows the application, the old and the new URL, and sets it once confirmed", async () => {
    project();
    const { status, lines, requests } = await run(["endpoint", "https://new.example.com"], {}, { confirm: true });
    expect(lines).toEqual([
      "intro: composure endpoint",
      `step: Mist (${APP_ID})`,
      `note(Interactions Endpoint URL):\nMist (${APP_ID})\n- ${ENDPOINT}\n+ ${url}`,
      "confirm: Send Mist's Interactions to the new URL? yes",
      `step: Mist → ${url}`,
      "outro: Discord accepted it.",
    ]);
    expect(patches(requests)).toEqual([{ route: "PATCH /applications/@me", body: { interactions_endpoint_url: url } }]);
    expect(status).toBe(0);
  });

  test("declined, or without a terminal and --yes, nothing changes", async () => {
    project();
    const declined = await run(["endpoint", url], {}, { confirm: false });
    const headless = await run(["endpoint", url]);
    expect([declined.lines.at(-1), headless.lines.at(-1)]).toEqual(["fail: Cancelled.", "fail: Not changed: pass --yes to change it without a terminal."]);
    expect([declined.status, headless.status, ...patches(declined.requests), ...patches(headless.requests)]).toEqual([1, 1]);
    const yes = await run(["endpoint", url, "--yes"], { me: { interactions_endpoint_url: null } });
    expect(yes.text).toContain(`- none\n+ ${url}`);
    expect([yes.status, patches(yes.requests).length]).toEqual([0, 1]);
  });

  test("the URL it already has changes nothing", async () => {
    project();
    const { status, lines, requests } = await run(["endpoint", ENDPOINT]);
    expect([status, lines.at(-1), patches(requests)]).toEqual([0, "outro: Nothing to change: that is its Interactions Endpoint URL.", []]);
  });

  test("a URL Discord cannot use is refused before any request", async () => {
    project();
    for (const [bad, why] of [
      ["http://bot.example.com", "only https"],
      ["https://localhost:3000", "cannot reach this machine"],
      ["https://", "not a URL"],
    ] as const) {
      const { status, text, requests } = await run(["endpoint", bad]);
      expect([status, text, requests]).toEqual([1, expect.stringContaining(why), []]);
    }
  });

  test("a URL that does not answer Discord's PING: what to check, with the key it must have", async () => {
    project();
    const invalid = () => Response.json({ code: 50035, message: "Invalid Form Body" }, { status: 400 });
    const { status, lines } = await run(["endpoint", url, "--yes"], { answers: { "PATCH /applications/@me": invalid } });
    expect(lines.at(-1)).toContain("Invalid Form Body");
    expect(lines.at(-1)).toContain(`its DISCORD_PUBLIC_KEY is this application's: ${KEY}`);
    expect(status).toBe(1);
  });

  test("no token, or one Discord rejects", async () => {
    project({ ".env.production.local": undefined });
    expect((await run(["endpoint", url])).lines.at(-1)).toBe("fail: DISCORD_TOKEN is not set: put it in .env.production.local (Developer Portal → Bot → Reset Token)");
    project();
    const rejected = await run(["endpoint", url], { answers: { "GET /applications/@me": unauthorized } });
    expect([rejected.status, rejected.lines.at(-1)]).toEqual([1, expect.stringContaining("fail: Discord rejected DISCORD_TOKEN: reset it")]);
  });
});
