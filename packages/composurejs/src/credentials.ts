import { CredentialsError } from "./errors.ts";
import { fromHex } from "./verify.ts";

/** What identifies and authorizes the Discord application (ADR 0008). */
export interface Credentials {
  /** Hex Ed25519 public key from the Developer Portal; verifies Interactions. */
  publicKey: string;
  /** Bot token; enables `c.bot`. */
  token?: string | undefined;
  applicationId?: string | undefined;
}

export const PUBLIC_KEY_VAR = "DISCORD_PUBLIC_KEY";
export const TOKEN_VAR = "DISCORD_TOKEN";
export const APPLICATION_ID_VAR = "DISCORD_APPLICATION_ID";

/**
 * Reads Credentials from the conventional `DISCORD_*` names of an Env record (`env` on Workers,
 * `process.env` on Node and Bun), without the whitespace a pasted secret or a secret file's last
 * line brings. Throws a {@link CredentialsError} naming `DISCORD_PUBLIC_KEY` when it is missing or malformed.
 */
export function credentialsFromEnv(env: unknown): Credentials {
  const lookup = (name: string): string | undefined => {
    const value = env && typeof env === "object" ? (env as Record<string, unknown>)[name] : undefined;
    return (typeof value === "string" && value.trim()) || undefined;
  };
  const publicKey = lookup(PUBLIC_KEY_VAR);
  if (!publicKey) throw new CredentialsError(`${PUBLIC_KEY_VAR} is not set`);
  // Checked here, where the variable's name is known. The value is not repeated: it may be the token, pasted in the wrong place.
  if (fromHex(publicKey)?.length !== 32) throw new CredentialsError(`${PUBLIC_KEY_VAR} is not a public key: expected 64 hex characters (General Information → Public Key)`);
  return { publicKey, token: lookup(TOKEN_VAR), applicationId: lookup(APPLICATION_ID_VAR) };
}
