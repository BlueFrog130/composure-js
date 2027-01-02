// The Handler Lock (ADR 0029): the committed list of every Handler Id a bot ships, with what each
// captures and a fingerprint of what it does (ADR 0035). A deploy that drops an id, or changes what
// one captures, turns buttons already sent into the Fallback; one that gives an id to other code
// makes them run it. The lock makes both visible in review and stops them in CI.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ShippedHandler } from "./transform.ts";

export const LOCK_FILE = "composure.handlers.json";

export interface LockedHandler {
  /** `file: owner`, as in errors. */
  where: string;
  /** The captured paths, in custom_id order. */
  captures: string[];
  /** A generated id's {@link fingerprint}; an id given with `named()` stays with its handler, so it has none. */
  hash?: string;
}

/** Handler Id → where it is, what it captures and what it does. */
export type HandlerLock = Record<string, LockedHandler>;

export interface LockDiff {
  /** Ids the lock lists that the code no longer ships. */
  removed: string[];
  /** Ids whose captures changed, so their old custom_ids no longer decode. */
  changed: string[];
  /** Generated ids that now belong to another handler, which old buttons would run. */
  moved: string[];
  /** Generated ids whose handler was edited in place: nothing breaks. */
  edited: string[];
  /** Generated ids locked without a fingerprint (by 0.2 or earlier), so a move cannot be seen. */
  unhashed: string[];
  /** Ids the code ships that the lock does not list yet. */
  added: string[];
}

export function lockOf(handlers: Iterable<ShippedHandler>): HandlerLock {
  const out: HandlerLock = {};
  for (const { id, where, captures, hash, named } of handlers) out[id] = { where, captures: [...captures], ...(!named && { hash }) };
  return out;
}

export function readLock(file: string): HandlerLock | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as HandlerLock;
  } catch (error) {
    throw new Error(`${LOCK_FILE} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
}

/** Sorted by id, so diffs of the file are stable. */
export function formatLock(lock: HandlerLock): string {
  const sorted = Object.fromEntries(
    Object.keys(lock)
      .sort()
      .map((id) => [id, lock[id]!]),
  );
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

/** Writes the lock when its content changed, however a formatter has laid the file out; true if it did. */
export function writeLock(file: string, lock: HandlerLock): boolean {
  const text = formatLock(lock);
  const existing = readLock(file);
  if (existing && formatLock(existing) === text) return false;
  writeFileSync(file, text);
  return true;
}

export function diffLock(locked: HandlerLock, handlers: readonly ShippedHandler[]): LockDiff {
  const current = new Map(handlers.map((h) => [h.id, h]));
  const diff: LockDiff = { removed: [], changed: [], moved: [], edited: [], unhashed: [], added: [] };
  for (const [id, entry] of Object.entries(locked).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const now = current.get(id);
    if (!now) diff.removed.push(id);
    else if (now.captures.join(",") !== entry.captures.join(",")) diff.changed.push(id);
    else if (now.named || entry.hash === now.hash) continue;
    else if (entry.hash === undefined) diff.unhashed.push(id);
    else diff[isMoved(now, entry, locked, handlers) ? "moved" : "edited"].push(id);
  }
  diff.added = [...current.keys()].filter((id) => !(id in locked)).sort();
  return diff;
}

/**
 * Whether the other code under a generated id is another handler rather than an edit of the same
 * one. An id is a position among the handlers of its owner, so it changes hands when handlers are
 * added, removed or reordered there. Doubt counts as moved: a needless question costs a local build,
 * a missed one makes old buttons run the wrong handler.
 */
function isMoved(now: ShippedHandler, entry: LockedHandler, locked: HandlerLock, handlers: readonly ShippedHandler[]): boolean {
  const before = Object.entries(locked).filter(([id, h]) => h.where === entry.where && id !== now.id);
  const after = handlers.filter((h) => h.where === entry.where && h.id !== now.id);
  // What this id runs now, another id ran before; or what it ran, another id took over.
  if (before.some(([, h]) => h.hash === now.hash)) return true;
  if (after.some((h) => h.hash === entry.hash && locked[h.id]?.hash !== entry.hash && !(h.named && h.id in locked))) return true;
  // Neither, so this handler was edited too: it kept its position unless the handlers around it changed.
  const shifted = before.some(([id]) => !after.some((h) => h.id === id)) || after.some((h) => h.series === now.series && !(h.id in locked));
  // A later handler that is still itself, and like no other, pins every position before it.
  const isOnly = (hash: string) => before.filter(([, h]) => h.hash === hash).length === 1 && after.filter((h) => h.hash === hash).length === 1;
  return shifted && !after.some((h) => h.series === now.series && h.ordinal > now.ordinal && locked[h.id]?.hash === h.hash && isOnly(h.hash));
}

/** The line `named()` goes on for `id` to stay with the handler it had: where that one is now, if it was not edited as well. */
function findMoved(id: string, locked: HandlerLock, handlers: readonly ShippedHandler[]): ShippedHandler | undefined {
  const { hash, where, captures } = locked[id]!;
  const same = handlers.filter((h) => h.id !== id && !h.named && h.hash === hash && locked[h.id]?.hash !== hash && h.captures.join(",") === captures.join(","));
  return same.find((h) => h.where === where) ?? same[0];
}

/** What answers "This message is outdated.", one line per handler: `- _Kq3vX9a (src/counter.tsx: Counter)`. */
export function describeBreaks(diff: LockDiff, locked: HandlerLock, handlers: readonly ShippedHandler[]): string {
  const current = new Map(handlers.map((h) => [h.id, h]));
  const lines = [
    ...diff.removed.map((id) => {
      const at = findMoved(id, locked, handlers);
      return `  - ${id} (${locked[id]!.where}): no longer in the code${at ? `; its handler is now at ${at.at}: write it as named("${id}", ..) to keep its buttons working` : ""}`;
    }),
    ...diff.changed.map((id) => `  - ${id} (${current.get(id)!.where}): captures [${current.get(id)!.captures.join(", ")}], was [${locked[id]!.captures.join(", ")}]`),
  ];
  return lines.join("\n");
}

/** What would run another handler, one line per id, each with the `named()` call that keeps it where it was. */
export function describeMoves(diff: LockDiff, locked: HandlerLock, handlers: readonly ShippedHandler[]): string {
  const current = new Map(handlers.map((h) => [h.id, h]));
  return diff.moved
    .map((id) => {
      const at = findMoved(id, locked, handlers);
      const now = `  - ${id} (${locked[id]!.where}): now runs the handler at ${current.get(id)!.at}`;
      return at
        ? `${now}; the one it ran is at ${at.at}: write it as named("${id}", ..)`
        : `${now}; the one it ran is gone, or was edited too: if it is still there, write it as named("${id}", ..)`;
    })
    .join("\n");
}

/** Whether this is a CI run, where the lock is checked and never written. */
export const inCi = (env: Record<string, string | undefined> = process.env) => !!env.CI && env.CI !== "false" && env.CI !== "0";
