// `composure endpoint <url>`: tells Discord where the deployed bot is (ADR 0045).
import { resolve } from "node:path";
import { InvalidArgumentError } from "commander";
import { DiscordApiError, TOKEN_VAR } from "composurejs";
import { BotClient, editCurrentApplication, getCurrentApplication } from "composurejs/rest";
import { SyncError } from "composurejs/sync";
import type { Io } from "./cli.ts";
import { readEnv, secretsFile } from "./project.ts";

export interface EndpointOptions {
  root: string;
  mode: string;
  yes?: boolean;
}

/** An Interactions Endpoint URL as Discord takes it: https, and `/interactions` when only the host is given. */
export function endpointUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch {
    throw new InvalidArgumentError("not a URL");
  }
  if (url.protocol !== "https:") throw new InvalidArgumentError("Discord takes only https URLs");
  if (/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(url.hostname)) throw new InvalidArgumentError("Discord cannot reach this machine by that name; vite dev opens a tunnel");
  if (url.pathname === "/") url.pathname = "/interactions";
  return url.href;
}

/** `composure endpoint`: shows the application, the old and the new URL, and sets it after confirming. */
export async function endpoint(url: string, options: EndpointOptions, io: Io): Promise<number> {
  const { ui } = io;
  ui.intro("composure endpoint");
  try {
    const token = readEnv(resolve(options.root), options.mode, io)[TOKEN_VAR]?.trim();
    if (!token) throw new SyncError(`${TOKEN_VAR} is not set: put it in ${secretsFile(options.mode)} (Developer Portal → Bot → Reset Token)`);
    const client = new BotClient(token, { maxRateLimitWait: 60_000, ...(io.transport && { transport: io.transport }) });
    const me = await ui.step(
      "Reading the token's application",
      () => getCurrentApplication(client),
      (app) => `${app.name} (${app.id})`,
    );
    const now = me.interactions_endpoint_url;
    if (now === url) {
      ui.outro("Nothing to change: that is its Interactions Endpoint URL.");
      return 0;
    }
    ui.note(`${ui.style("target", `${me.name} (${me.id})`)}\n${ui.style("delete", `- ${now ?? "none"}`)}\n${ui.style("create", `+ ${url}`)}`, "Interactions Endpoint URL");
    if (!options.yes) {
      if (!ui.confirm) {
        ui.fail("Not changed: pass --yes to change it without a terminal.");
        return 1;
      }
      if (!(await ui.confirm(`Send ${me.name}'s Interactions to the new URL?`))) {
        ui.fail("Cancelled.");
        return 1;
      }
    }
    try {
      await ui.step(
        "Setting it; Discord sends the URL a signed PING first",
        () => editCurrentApplication(client, { interactions_endpoint_url: url }),
        () => `${me.name} → ${url}`,
      );
    } catch (error) {
      if (!(error instanceof DiscordApiError && error.status === 400)) throw error;
      throw new SyncError(
        `${error.message}\nDiscord got no valid answer to its PING from ${url}. Check that the bot is deployed and answers there, and that its DISCORD_PUBLIC_KEY is this application's: ${me.verify_key}`,
      );
    }
    ui.outro("Discord accepted it.");
    return 0;
  } catch (error) {
    const rejected = error instanceof DiscordApiError && error.status === 401;
    if (rejected) ui.fail(`Discord rejected ${TOKEN_VAR}: reset it (Developer Portal → Bot → Reset Token) and update it where it is set.`);
    else ui.fail(error instanceof SyncError ? error.message : `Not changed: ${(error as Error).message}`);
    return 1;
  }
}
