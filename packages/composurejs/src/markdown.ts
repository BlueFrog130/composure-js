// Discord's markdown for what bots write most: mentions, timestamps, text shown as it was typed, and
// blocks of several lines.

type HasId = string | { readonly id: string };
const idOf = (target: HasId) => (typeof target === "string" ? target : target.id);

/**
 * Mentions, from an id or anything with one: `mention.user(c.user)`, `mention.channel(channelId)`.
 * Whether a mention pings is up to the message's `allowedMentions`: by default a user's does and a
 * role's does not.
 */
export const mention = {
  user: (user: HasId) => `<@${idOf(user)}>`,
  role: (role: HasId) => `<@&${idOf(role)}>`,
  channel: (channel: HasId) => `<#${idOf(channel)}>`,
};

/**
 * How a {@link timestamp} is shown, in the reader's language: `t` 16:20, `T` 16:20:30, `d` 20/04/2021,
 * `D` April 20, 2021, `f` April 20, 2021 at 16:20, `F` the same with the weekday, `s` 20/04/2021, 16:20,
 * `S` 20/04/2021, 16:20:30, `R` 2 months ago.
 */
export type TimestampStyle = "t" | "T" | "d" | "D" | "f" | "F" | "s" | "S" | "R";

/**
 * A time everyone sees in their own timezone: `timestamp(Date.now() + 60_000, "R")` is "in a minute".
 * Takes a Date, milliseconds as `Date.now()` gives them, or an ISO 8601 string as Discord sends
 * (`member.joined_at`). Default style `"f"`.
 */
export function timestamp(time: Date | number | string, style?: TimestampStyle): string {
  const ms = new Date(time).getTime();
  if (Number.isNaN(ms)) throw new TypeError("timestamp() needs a valid time");
  return `<t:${Math.floor(ms / 1000)}${style ? `:${style}` : ""}>`;
}

/**
 * Text someone typed, escaped so that Discord shows it as they typed it: no formatting, headings,
 * lists, masked links, mentions or emoji tags. Plain links stay links. It does not decide who is
 * pinged: a message's `allowedMentions` does. Longer than the original by one `\` per character escaped.
 */
export function escapeMarkdown(text: string): string {
  // A link is matched first and kept: inside one a `\` would become part of the address. Characters
  // that format only at the start of a line (`# `, `- `, `> `, `1. `) are escaped only there.
  return text.replace(/https?:\/\/[^\s\\*~|`<>[\]()]+|[\\*_~`|<[\]]|[-+#>](?<=^[ \t]*.)|[.)](?<=^[ \t]*\d+.)/gm, (found) => (found.length > 1 ? found : `\\${found}`));
}

/**
 * Raw multi-line markdown: keeps newlines, removes the indentation common to all lines and
 * blank first/last lines. `{md`..`}` inside `<Text>`, where JSX would collapse lines.
 */
export function md(strings: TemplateStringsArray, ...values: unknown[]): string {
  // Dedent the literal parts only, so interpolated values cannot change the indentation.
  const HOLE = "\u0000";
  const raw = strings.join(HOLE);
  const lines = raw
    .replace(/^[ \t]*\r?\n/, "")
    .replace(/\r?\n[ \t]*$/, "")
    .split(/\r?\n/);
  const indent = Math.min(...lines.filter((l) => l.trim() !== "").map((l) => l.match(/^[ \t]*/)![0].length));
  let i = 0;
  return lines
    .map((l) => l.slice(Number.isFinite(indent) ? indent : 0))
    .join("\n")
    .replaceAll(HOLE, () => String(values[i++]));
}
