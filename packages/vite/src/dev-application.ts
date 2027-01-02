// The Dev Application as the Dev Loop knows it: read once with its token, and checked against the
// App's public key before a Tunnel is opened, so a wrong key is said at once and not by Discord
// refusing the endpoint a minute later (ADR 0045).
import { DiscordApiError, type Transport } from "composurejs";
import { BotClient, getCurrentApplication } from "composurejs/rest";
import type { DevLog } from "./dev-log.ts";
import type { Variable } from "./env.ts";
import { patiently, StageError } from "./stage.ts";

export type Application = Awaited<ReturnType<typeof getCurrentApplication>>;

/** Reads the token's application, once for every stage that needs it; a failure is not kept. */
export function applicationReader(token: string, { info, transport }: DevLog & { transport?: Transport | undefined }): () => Promise<Application> {
  const client = new BotClient(token, { maxRateLimitWait: 0, ...(transport && { transport }) });
  let reading: Promise<Application> | undefined;
  return () =>
    (reading ??= patiently(() => getCurrentApplication(client), info).catch((error: unknown) => {
      reading = undefined;
      throw error;
    }));
}

export interface CredentialsCheck extends DevLog {
  /** `dev.application`: only its key is ever compared or used. */
  application: string;
  readApplication(): Promise<Application>;
  /** Where `DISCORD_TOKEN` comes from. */
  tokenFrom: string;
  /** `DISCORD_PUBLIC_KEY` as the App sees it. */
  publicKey: Variable | undefined;
  /** Gives the App a public key; undefined when it does not run in this process (a Worker). */
  provide: ((publicKey: string) => void) | undefined;
}

/**
 * Fails with a {@link StageError} (`credentials`) when Discord rejects the token, or the public key
 * is another application's. A missing key is the token's application's: `provide`d, else logged as
 * the line to add. Nothing is compared when the token's application is not `dev.application`, which
 * Repoint reports. Resolves to the token's application.
 */
export async function checkCredentials(options: CredentialsCheck): Promise<Application> {
  const { tokenFrom, publicKey, provide, info, warn } = options;
  let me: Application;
  try {
    me = await options.readApplication();
  } catch (error) {
    const rejected = error instanceof DiscordApiError && error.status === 401;
    throw new StageError(
      "credentials",
      rejected
        ? `Discord rejected DISCORD_TOKEN (${tokenFrom}): reset it (Developer Portal → Bot → Reset Token) and update it there.`
        : `reading the token's application: ${(error as Error).message}`,
    );
  }
  if (me.id !== options.application) return me;
  if (!publicKey) {
    if (provide) {
      provide(me.verify_key);
      info(`DISCORD_PUBLIC_KEY is not set: using application ${me.id}'s, read with DISCORD_TOKEN`);
    } else {
      warn(
        `DISCORD_PUBLIC_KEY is not set. Unless the App gets its Credentials elsewhere, add this line to .env.local (application ${me.id}'s key): DISCORD_PUBLIC_KEY=${me.verify_key}`,
      );
    }
  } else if (publicKey.value.toLowerCase() !== me.verify_key.toLowerCase()) {
    throw new StageError(
      "credentials",
      `DISCORD_PUBLIC_KEY (${publicKey.from}) is not the public key of application ${me.id}, whose token is DISCORD_TOKEN (${tokenFrom}), so the App would reject everything Discord sends. Both must be the Dev Application's; its key is ${me.verify_key}.`,
    );
  }
  return me;
}
