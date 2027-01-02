// Rate limits (ADR 0006): each bucket's remaining count, tracked from Discord's headers with the
// requests still unanswered counted against it, so a burst waits its turn instead of running into
// 429s. State is per isolate and per Transport: every `fetch` client of a bot shares it, and a test's
// own Transport starts clean.
//
// A request that waits only ever waits on its own timer, never on another request's promise. On
// Workers the other request may belong to another invocation, which can be cancelled at any time and
// whose promises must not be awaited across invocations. For the same reason a Turn expires by itself:
// one left behind by a cancelled invocation stops holding others up.
import type { Transport } from "../transport.ts";

/** How often a request waiting for another's answer looks again, in ms. */
export const POLL = 50;
/** How long an unanswered request counts against its bucket, and how long a bucket of unknown size is filled one request at a time, in ms. */
const ANSWER_LIMIT = 1000;
/** Tracked buckets before expired ones are dropped: every Interaction token is its own. */
const MAX_TRACKED = 500;
/** Path parameters that give a route its own rate limit bucket. */
const MAJOR_PARAMS = ["channel_id", "guild_id", "webhook_id", "webhook_token"];

interface Bucket {
  /** Requests Discord still allows in the window that ends at `resetAt` (this isolate's clock). */
  remaining: number;
  resetAt: number;
  /** The same end by Discord's clock (`X-RateLimit-Reset`): tells an answer about a newer window from a late one. */
  window: number;
  /** While the bucket's size is unknown, requests go one at a time until this time. */
  probeUntil: number;
  /** Requests in this bucket, sent or waiting, in the order they are served. */
  turns: Turn[];
}

/** What a route's answers said of its limit, which holds for every channel, guild or webhook it is used on. */
interface RouteLimit {
  bucket: string;
  /** Requests per window; infinite when Discord's answers carry no limit. */
  limit: number | undefined;
}

class RateLimits {
  readonly routes = new Map<string, RouteLimit>();
  readonly buckets = new Map<string, Bucket>();
  /** When each authorization's global limit ends. */
  readonly globals = new Map<string, number>();
  #swept = 0;

  bucket(key: string): Bucket {
    let bucket = this.buckets.get(key);
    if (!bucket) this.buckets.set(key, (bucket = { remaining: 0, resetAt: 0, window: 0, probeUntil: 0, turns: [] }));
    return bucket;
  }

  /** Keeps the bucket's turns that `stays` picks, and forgets a bucket that has neither turns nor a window. */
  keep(key: string, bucket: Bucket, stays: (turn: Turn) => boolean): void {
    bucket.turns = bucket.turns.filter(stays);
    if (bucket.turns.length === 0 && bucket.resetAt <= Date.now()) this.buckets.delete(key);
  }

  /** Forgets what has expired once a lot is tracked, at most once a second: a busy server would otherwise walk every bucket on each answer. */
  sweep(now: number): void {
    if (this.buckets.size + this.routes.size <= MAX_TRACKED || now - this.#swept < 1000) return;
    this.#swept = now;
    for (const [key, { resetAt, turns }] of this.buckets) if (resetAt <= now && turns.every((t) => t.until <= now)) this.buckets.delete(key);
    if (this.routes.size > MAX_TRACKED) this.routes.clear();
  }
}

const limitsOf = new WeakMap<Transport, RateLimits>();

/** One request's place in its bucket, kept over its retries until {@link leave}. */
export class Turn {
  readonly #limits: RateLimits;
  readonly #auth: string;
  readonly #route: string;
  readonly #major: string;
  #key: string;
  /** Not to be sent before this time (a 429's `retry_after`). */
  #notBefore = 0;
  state: "waiting" | "sent" | "answered" = "waiting";
  /** Counts for others until this time; pushed back by each look at the bucket. */
  until: number;

  constructor(transport: Transport, auth: string, route: string, params: Readonly<Record<string, string>> = {}) {
    let limits = limitsOf.get(transport);
    if (!limits) limitsOf.set(transport, (limits = new RateLimits()));
    this.#limits = limits;
    this.#auth = auth;
    this.#route = route;
    this.#major = MAJOR_PARAMS.map((name) => params[name] ?? "").join("/");
    this.until = Date.now() + ANSWER_LIMIT;
    this.#key = this.#bucketKey();
    limits.bucket(this.#key).turns.push(this);
  }

  /** Whether the authorization's global limit is what holds the request up. */
  get global(): boolean {
    return (this.#limits.globals.get(this.#auth) ?? 0) > Date.now();
  }

  /** How long to wait, in ms, before asking again; 0 when the request is to be sent now. */
  next(): number {
    const now = Date.now();
    this.#follow();
    const bucket = this.#limits.bucket(this.#key);
    bucket.turns = bucket.turns.filter((t) => t === this || t.until > now);
    // Dropped as expired while its timer ran late: it has waited longest.
    if (!bucket.turns.includes(this)) bucket.turns.unshift(this);
    const limit = this.#limits.routes.get(this.#route)?.limit;
    if (limit === undefined && bucket.turns.length === 1 && bucket.probeUntil <= now) bucket.probeUntil = now + ANSWER_LIMIT;

    const live = bucket.resetAt > now;
    const allowed = live ? bucket.remaining : (limit ?? (bucket.probeUntil > now ? 1 : Infinity));
    const sent = bucket.turns.filter((t) => t.state === "sent").length;
    const ahead = bucket.turns.slice(0, bucket.turns.indexOf(this)).filter((t) => t.state === "waiting").length;
    let wait = Math.max(0, this.#notBefore - now, (this.#limits.globals.get(this.#auth) ?? 0) - now);
    // Unanswered requests may or may not be in `remaining` already: wait for their answers rather
    // than for the window's end, which can be too far off.
    if (ahead + sent >= allowed) wait = Math.max(wait, live && ahead >= allowed ? bucket.resetAt - now : POLL);
    this.state = wait > 0 ? "waiting" : "sent";
    this.until = now + wait + ANSWER_LIMIT;
    return wait;
  }

  /** The attempt is over, and its slot is free again. An answer's headers say what is left of the bucket. */
  done(response?: Response): void {
    const now = Date.now();
    this.state = "answered";
    this.until = now + ANSWER_LIMIT;
    if (!response) return;
    const { headers, ok } = response;
    const remaining = headers.get("X-RateLimit-Remaining");
    const resetAfter = headers.get("X-RateLimit-Reset-After");
    if (remaining === null || resetAfter === null) {
      // An error can come from in front of the API, so only a success says that there is no limit.
      if (ok && !this.#limits.routes.has(this.#route)) this.#limits.routes.set(this.#route, { bucket: this.#route, limit: Infinity });
      return;
    }
    const limit = headers.get("X-RateLimit-Limit");
    this.#limits.routes.set(this.#route, { bucket: headers.get("X-RateLimit-Bucket") ?? this.#route, limit: limit === null ? undefined : Number(limit) });
    this.#follow();
    const bucket = this.#limits.bucket(this.#key);
    const resetAt = now + Number(resetAfter) * 1000;
    const window = Number(headers.get("X-RateLimit-Reset") ?? resetAt / 1000);
    // Answers can arrive out of order: within a window the lowest count is the latest.
    if (window < bucket.window) return;
    bucket.remaining = window > bucket.window ? Number(remaining) : Math.min(bucket.remaining, Number(remaining));
    bucket.window = window;
    bucket.resetAt = resetAt;
    bucket.probeUntil = resetAt + ANSWER_LIMIT;
    this.#limits.sweep(now);
  }

  /** A 429: this request keeps its place and goes again after `ms`; a global one holds up every request of its authorization. */
  limited(ms: number, { headers }: Response, global: boolean): void {
    const until = Date.now() + ms;
    this.#notBefore = until;
    this.state = "waiting";
    if (global) this.#limits.globals.set(this.#auth, until);
    else if (!headers.has("X-RateLimit-Remaining")) {
      // Nothing known but the wait. With headers, a count left over means a limit narrower than the
      // bucket (e.g. a channel's name), which must not hold up the others.
      const bucket = this.#limits.bucket(this.#key);
      bucket.remaining = 0;
      bucket.resetAt = until;
      bucket.probeUntil = until + ANSWER_LIMIT;
    }
  }

  /** The request is over, however it ended. */
  leave(): void {
    const bucket = this.#limits.buckets.get(this.#key);
    if (bucket) this.#limits.keep(this.#key, bucket, (turn) => turn !== this);
  }

  #bucketKey(): string {
    return `${this.#auth} ${this.#limits.routes.get(this.#route)?.bucket ?? this.#route} ${this.#major}`;
  }

  /** Once an answer has named the route's bucket, moves there, with everyone who waits for the same one. */
  #follow(): void {
    const from = this.#key;
    const key = this.#bucketKey();
    if (key === from) return;
    const to = this.#limits.bucket(key);
    this.#limits.keep(from, this.#limits.bucket(from), (turn) => {
      if (turn.#bucketKey() !== key) return true;
      turn.#key = key;
      to.turns.push(turn);
      return false;
    });
    this.#key = key;
  }
}
