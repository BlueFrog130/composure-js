// `composure doctor`: everything that must be right before a bot answers, checked in one go; each
// problem comes with its fix (ADR 0045). Read-only, and never shows a secret's value.
import { resolve } from "node:path";
import { envProblems, findVariable, findWorkerVariable, isWorker, type Variable } from "@composurejs/vite";
import { APPLICATION_ID_VAR, credentialsFromEnv, DiscordApiError, PUBLIC_KEY_VAR, TOKEN_VAR } from "composurejs";
import { BotClient, getCurrentApplication } from "composurejs/rest";
import { configFromEnv, isGuildId, plan } from "composurejs/sync";
import type { Io } from "./cli.ts";
import { loadApp } from "./load.ts";
import { readEnv, readSource, secretsFile } from "./project.ts";

export interface DoctorOptions {
  app?: string;
  root: string;
  mode: string;
  guild?: string;
}

type Application = Awaited<ReturnType<typeof getCurrentApplication>>;

/** `composure doctor`: 1 when something is wrong, 0 when at most warnings were shown. */
export async function doctor(options: DoctorOptions, io: Io): Promise<number> {
  const { ui } = io;
  ui.intro("composure doctor");
  let problems = 0;
  const wrong = (problem: string, fix: string) => {
    problems++;
    ui.error(`${problem}\n${fix}`);
  };
  const root = resolve(options.root);
  const { mode } = options;
  const development = mode === "development";
  const file = secretsFile(mode);
  const rest = io.transport ? { transport: io.transport } : {};

  const env = readEnv(root, mode, io);
  const { source, entry } = await readSource({ root, mode, app: options.app }, ui);
  const dev = source.dev;
  const worker = isWorker(root);
  const project = { root, mode };
  /** A variable with where it is set: in tests without env files, always the environment. */
  const find = (name: string, from = findVariable): Variable | undefined => {
    if (io.readEnvFiles !== false) return from(name, project, io.env);
    const value = env[name]?.trim();
    return value ? { value, from: "the environment" } : undefined;
  };

  // Env files. What reaches a Worker matters in vite dev only: a deployed one has its own secrets.
  if (io.readEnvFiles !== false) for (const problem of envProblems(project, worker && development, io.env)) ui.warn(problem);

  // The token, and what Discord knows of its application.
  const token = find(TOKEN_VAR);
  const client = token && new BotClient(token.value, { maxRateLimitWait: 60_000, ...rest });
  let me: Application | undefined;
  if (!client) wrong(`${TOKEN_VAR} is not set.`, `Put it in ${file}: Developer Portal → Bot → Reset Token.`);
  else {
    try {
      me = await getCurrentApplication(client);
      ui.ok(`${TOKEN_VAR} (${token.from}) is ${me.name}'s, application ${me.id}`);
    } catch (error) {
      if (error instanceof DiscordApiError && error.status === 401)
        wrong(`Discord rejected ${TOKEN_VAR} (${token.from}).`, "Reset it (Developer Portal → Bot → Reset Token) and update it there.");
      else wrong(`Discord could not say whose ${TOKEN_VAR} is: ${(error as Error).message}`, "Check the network, then run this again.");
    }
  }
  if (me) checkApplication(me);

  // The public key.
  const key = find(PUBLIC_KEY_VAR, worker && development ? findWorkerVariable : findVariable);
  const malformed = key && keyProblem(key.value);
  if (!key) missingKey();
  else if (malformed) wrong(`${malformed} (in ${key.from})`, me ? `Set it to application ${me.id}'s: ${me.verify_key}` : "Copy it from the Developer Portal.");
  else if (me && key.value.toLowerCase() !== me.verify_key.toLowerCase()) {
    wrong(
      `${PUBLIC_KEY_VAR} (${key.from}) is not the public key of ${me.name}, whose token is ${TOKEN_VAR} (${token!.from}): the bot would reject everything Discord sends.`,
      `Take both from one application. ${me.name}'s key is ${me.verify_key}`,
    );
  } else ui.ok(`${PUBLIC_KEY_VAR} (${key.from}) ${me ? `is ${me.name}'s` : "has the form of a public key"}`);

  if (me) {
    await checkGuilds(me, token!.value);
    checkEndpoint(me);
  } else ui.warn("Without a working token, the public key's application, the servers and the endpoint were not checked.");

  try {
    const count = (await loadApp(root, entry, source)).definitions().length;
    ui.ok(`${entry} loads: ${count} Command${count === 1 ? "" : "s"}`);
  } catch (error) {
    wrong(`The App in ${entry} does not load: ${(error as Error).message}`, "Fix what the message names, or pass --app <file exporting the App>.");
  }

  if (problems > 0) {
    ui.fail(`${problems} problem${problems === 1 ? "" : "s"} found.`);
    return 1;
  }
  ui.outro("No problems found.");
  return 0;

  function missingKey() {
    if (worker && !development) {
      ui.warn(
        `${PUBLIC_KEY_VAR} is not set here, so it was not checked. The deployed Worker needs it as a secret (wrangler secret put ${PUBLIC_KEY_VAR})${me ? `: ${me.name}'s is ${me.verify_key}` : "."}`,
      );
    } else if (development && !worker && me && me.id === dev?.application) {
      ui.warn(`${PUBLIC_KEY_VAR} is not set: vite dev reads it from Discord with the token. To set it: ${PUBLIC_KEY_VAR}=${me.verify_key} in ${file}`);
    } else
      wrong(`${PUBLIC_KEY_VAR} is not set.`, me ? `Add to ${file}: ${PUBLIC_KEY_VAR}=${me.verify_key}` : `Put it in ${file}: Developer Portal → General Information → Public Key.`);
  }

  /** Whether the token is the one this mode means. */
  function checkApplication(me: Application) {
    const id = env[APPLICATION_ID_VAR]?.trim();
    if (id && id !== me.id)
      wrong(`${APPLICATION_ID_VAR} (${id}) is not the token's application (${me.id}).`, "Remove it: it is read from the token. Or use that application's token.");
    if (development) {
      if (!dev?.application) ui.warn("dev.application is not set in the Vite config, so vite dev does not point the endpoint at its tunnel.");
      else if (dev.application !== me.id) {
        wrong(
          `dev.application (${dev.application}) in the Vite config is not the token's application (${me.id}).`,
          "Use the Dev Application's token, or fix the id. Until then vite dev changes nothing at Discord.",
        );
      }
    } else if (dev?.application === me.id) ui.warn(`This is ${mode}, but the token is the Dev Application's (dev.application in the Vite config).`);
  }

  /** The servers Sync and vite dev send Commands to. */
  async function checkGuilds(me: Application, token: string) {
    let guilds: string[] = [];
    try {
      const { scopes } = configFromEnv({ ...env, [TOKEN_VAR]: token, [APPLICATION_ID_VAR]: me.id });
      guilds = Object.values(scopes).flat();
    } catch (error) {
      wrong((error as Error).message, "Scopes list server ids: Developer Mode → right-click the server → Copy Server ID.");
    }
    if (development) {
      if (dev?.guild) guilds.unshift(dev.guild);
      else ui.warn("dev.guild is not set in the Vite config, so vite dev syncs no Commands.");
    }
    if (options.guild) guilds = [options.guild];
    for (const guild of new Set(guilds)) {
      if (!isGuildId(guild)) {
        wrong(`dev.guild "${guild}" is not a server id.`, "Developer Mode → right-click the server → Copy Server ID.");
        continue;
      }
      try {
        // What Sync asks first: reading the server's Commands.
        await plan([], { token, applicationId: me.id, scopes: {}, guild }, rest);
        ui.ok(`Commands can be synced to server ${guild}`);
      } catch (error) {
        wrong((error as Error).message, "Then run this again.");
      }
    }
  }

  function checkEndpoint(me: Application) {
    const url = me.interactions_endpoint_url;
    const fix = "Once the bot is deployed: composure endpoint https://<its host>/interactions";
    if (!url) {
      if (development) ui.warn(`${me.name} has no Interactions Endpoint URL yet: vite dev sets it.`);
      else wrong(`${me.name} has no Interactions Endpoint URL, so Discord sends the bot nothing.`, fix);
    } else if (!development && new URL(url).hostname.endsWith(".trycloudflare.com")) wrong(`${me.name}'s Interactions Endpoint URL is a tunnel vite dev opened: ${url}`, fix);
    else ui.ok(`Interactions Endpoint URL: ${url}`);
  }
}

/** What is wrong with a public key's form; never repeats it, as it may be the token. */
function keyProblem(value: string): string | undefined {
  try {
    credentialsFromEnv({ [PUBLIC_KEY_VAR]: value });
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}
