// REST over an injectable Transport (ADR 0006). A request waits its turn in its rate limit bucket
// (rate-limits.ts), and a 429 is still waited out; a wait longer than `maxRateLimitWait` throws
// instead. Requests that are safe to repeat (not POST) are retried on network errors, timeouts and 5xx.
import type { AllowedMentions, Upload } from "../message-parts.ts";
import { DiscordApiError, RateLimitedError, RequestTimeoutError, TransportError } from "../errors.ts";
import { defaultLogger, type Logger } from "../log.ts";
import { DISCORD_API, fetchTransport, formData, type Transport } from "../transport.ts";
import { POLL, Turn } from "./rate-limits.ts";
import type { OperationRoutes } from "./operations.d.ts";
import type { operations } from "./schema.d.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type Op = keyof operations;

/** One Endpoint: method and path template exactly as in Discord's OpenAPI spec, plus its operationId. */
export interface Route<O extends Op = Op> {
  readonly method: OperationRoutes[O][0];
  readonly path: OperationRoutes[O][1];
  readonly op: O;
}

/** Declares an Endpoint by the operationId in Discord's spec, which its method and path must match. */
export function route<O extends Op>(method: OperationRoutes[O][0], path: OperationRoutes[O][1], op: O): Route<O> {
  return { method, path, op };
}

type JsonOf<T> = T extends { content: { "application/json": infer B } } ? B : never;
/** The JSON request body of operation `O`. */
export type RequestBody<O extends Op> = operations[O] extends { requestBody?: infer R } ? JsonOf<NonNullable<R>> : never;
/** The JSON response of operation `O`; `undefined` for 204s. */
export type ResponseBody<O extends Op> = operations[O]["responses"] extends infer R
  ? R extends { 200: infer S }
    ? JsonOf<S>
    : R extends { 201: infer S }
      ? JsonOf<S>
      : undefined
  : never;
/** The query parameters of operation `O`. */
export type Query<O extends Op> = operations[O]["parameters"] extends { query?: infer Q } ? { [K in keyof NonNullable<Q>]?: NonNullable<Q>[K] | undefined } : never;

/** The path parameters of operation `O`, by name; `never` when it has none. */
export type PathParams<O extends Op> = operations[O]["parameters"] extends { path: infer P extends object } ? { [K in keyof P]: string } : never;

export interface RestOptions {
  /** Default `fetch`. Clients with the same Transport (and authorization) share their rate limits, so pass one function, not a new one per client. */
  transport?: Transport | undefined;
  /**
   * Longest wait for one rate limit window to end, in ms, before throwing {@link RateLimitedError}.
   * A burst that takes several windows waits for each. Default 2000 (Sync uses 60000).
   */
  maxRateLimitWait?: number | undefined;
  logger?: Logger | undefined;
  /** Default `https://discord.com/api/v10`. */
  apiBase?: string | undefined;
  /** Longest wait for one attempt's response, in ms, its body included, before {@link RequestTimeoutError}. Default 10000. */
  timeout?: number | undefined;
  /** Who messages sent through this client may ping, unless they say so themselves. Default `{ parse: ["users"] }`: never roles or everyone. */
  allowedMentions?: AllowedMentions | undefined;
  /** @internal The Owning Route Views sent through this client mark their handlers with (ADR 0026). */
  route?: string | undefined;
}

/** What a request to an Endpoint takes, typed from the spec by its operation. */
export type RequestInit<O extends Op> = RequestInput<O> &
  /** Path parameters by name, as in the template. */
  ([PathParams<O>] extends [never] ? { params?: undefined } : { params: PathParams<O> });

interface RequestInput<O extends Op> {
  query?: Query<O> | undefined;
  /** A JSON body. */
  body?: RequestBody<O> | undefined;
  /** Files: the body is sent as multipart, `payload_json` plus `files[n]`. */
  files?: readonly Upload[] | undefined;
  /** `X-Audit-Log-Reason`. */
  reason?: string | undefined;
  /** A prebuilt multipart body, sent as is. */
  multipart?: FormData | undefined;
}

/** {@link RequestInit} of any operation. */
type Init = Omit<RequestInput<Op>, "query" | "body"> & { params?: Record<string, string>; query?: Record<string, QueryValue>; body?: unknown };
type QueryValue = string | number | boolean | readonly string[] | undefined;

declare const __COMPOSURE_VERSION__: string | undefined;
const VERSION = typeof __COMPOSURE_VERSION__ === "string" ? __COMPOSURE_VERSION__ : "dev";
const USER_AGENT = `DiscordBot (https://github.com/BlueFrog130/composure-js, ${VERSION})`;
/** 429s waited out per request before giving up. */
const MAX_LIMITED = 2;
/** Delays before retrying a request that is safe to repeat, after a network error, timeout or 5xx. */
const RETRY_DELAYS = [250, 1000];
const RETRY_STATUS = new Set([500, 502, 503, 504]);
/** Sends requests to Discord; the Bot and Interaction Clients build on it. */
export class RestClient {
  readonly #authorization: string | undefined;
  readonly #transport: Transport;
  readonly #maxWait: number;
  readonly #logger: Logger;
  readonly #base: string;
  readonly #timeout: number;
  /** @internal The Owning Route of Views sent through this client. */
  readonly route: string | undefined;
  /** @internal Who its messages may ping. */
  readonly allowedMentions: AllowedMentions | undefined;

  constructor(authorization: string | undefined, options: RestOptions = {}) {
    this.#authorization = authorization;
    this.#transport = options.transport ?? fetchTransport;
    this.#maxWait = options.maxRateLimitWait ?? 2000;
    this.#logger = options.logger ?? defaultLogger();
    this.#base = options.apiBase ?? DISCORD_API;
    this.#timeout = options.timeout ?? 10_000;
    this.route = options.route;
    this.allowedMentions = options.allowedMentions;
  }

  /** Sends one request to `route`, decoding the JSON response (`undefined` for 204). */
  async request<O extends Op>(route: Route<O>, ...[typed]: [PathParams<O>] extends [never] ? [init?: RequestInit<O>] : [init: RequestInit<O>]): Promise<ResponseBody<O>> {
    const init = (typed ?? {}) as Init;
    const template = `${route.method} ${route.path}`;
    const url = this.#base + fillPath(route.path, init.params ?? {}) + queryString(init.query);
    const turn = new Turn(this.#transport, this.#authorization ?? "-", template, init.params);
    try {
      return await this.#attempts(route, template, url, init, turn);
    } finally {
      turn.leave();
    }
  }

  /** Sends the request in its turn, again after a 429 or a failure worth a retry. */
  async #attempts<O extends Op>(route: Route<O>, template: string, url: string, init: Init, turn: Turn): Promise<ResponseBody<O>> {
    const repeatable = route.method !== "POST";
    const failed = (error: unknown) => transportError(template, error, init.params);
    let limited = 0;
    let retries = 0;

    for (;;) {
      for (let wait; (wait = turn.next()) > 0; await sleep(wait)) {
        // A look at the bucket every POLL ms is not a rate limit wait: it is for an answer on its way.
        if (wait <= Math.max(this.#maxWait, POLL)) continue;
        const global = turn.global;
        this.#logger.warn({ msg: "Rate limit bucket used up; giving up", route: template, retryAfter: wait / 1000, global });
        throw new RateLimitedError(template, wait / 1000, global);
      }

      const headers = new Headers({ "User-Agent": USER_AGENT });
      if (this.#authorization) headers.set("Authorization", this.#authorization);
      if (init.reason) headers.set("X-Audit-Log-Reason", encodeURIComponent(init.reason));
      let body: BodyInit | undefined;
      if (init.multipart) body = init.multipart;
      else if (init.files?.length) body = formData(init.body ?? {}, init.files);
      else if (init.body !== undefined) {
        headers.set("Content-Type", "application/json");
        // Discord takes permission sets as decimal strings.
        body = JSON.stringify(init.body, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value));
      }

      let response: Response;
      let text: string;
      try {
        [response, text] = await this.#send(url, { method: route.method, headers, ...(body !== undefined && { body }) }, template, turn, failed);
      } catch (error) {
        const delay = RETRY_DELAYS[retries];
        if (!repeatable || delay === undefined) throw error;
        retries++;
        this.#logger.debug({ msg: "REST request failed; retrying", route: template, error: (error as Error).message });
        await sleep(delay);
        continue;
      }
      this.#logger.debug({ msg: "REST response", route: template, status: response.status });

      const delay = RETRY_DELAYS[retries];
      if (RETRY_STATUS.has(response.status) && repeatable && delay !== undefined) {
        retries++;
        this.#logger.debug({ msg: "Discord answered 5xx; retrying", route: template, status: response.status });
        await sleep(delay);
        continue;
      }
      if (response.status === 429) {
        const limit = parseJson(text) as { retry_after?: number; global?: boolean } | undefined;
        const retryAfter = limit?.retry_after ?? Number(response.headers.get("Retry-After") ?? 1);
        const global = limit?.global ?? false;
        turn.limited(retryAfter * 1000, response, global);
        if (retryAfter * 1000 > this.#maxWait || ++limited > MAX_LIMITED) {
          this.#logger.warn({ msg: "Rate limited; giving up", route: template, retryAfter, global });
          throw new RateLimitedError(template, retryAfter, global);
        }
        this.#logger.debug({ msg: "Rate limited; waiting", route: template, retryAfter });
        continue;
      }
      if (!response.ok) {
        const error = parseJson(text) as { code?: number; message?: string; errors?: unknown } | undefined;
        throw new DiscordApiError(response.status, error?.code, template, error?.errors, error?.message ?? response.statusText);
      }
      return (response.status === 204 ? undefined : parseJson(text)) as ResponseBody<O>;
    }
  }

  /**
   * One attempt: the response and its body, both bounded by the timeout, since a body can stall too.
   * The signal aborts `fetch`; the race covers Transports that ignore it.
   */
  async #send(url: string, init: globalThis.RequestInit, template: string, turn: Turn, failed: (error: unknown) => TransportError): Promise<[Response, string]> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new RequestTimeoutError(template, this.#timeout));
      }, this.#timeout);
    });
    try {
      const response = await Promise.race([this.#transport(new Request(url, { ...init, signal: controller.signal })), timedOut]);
      turn.done(response);
      return [response, await Promise.race([response.text(), timedOut])];
    } catch (error) {
      turn.done();
      // Only the timeout aborts; a Transport may reject on that before `timedOut` does.
      throw controller.signal.aborted ? new RequestTimeoutError(template, this.#timeout) : failed(error);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** REST authorized by the bot token: `c.bot`. */
export class BotClient extends RestClient {
  constructor(token: string, options: RestOptions = {}) {
    super(`Bot ${token}`, options);
  }
}

function fillPath(template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing path parameter "${name}" for ${template}`);
    // Not escaped by encodeURIComponent: each resolves to another path, so another endpoint.
    if (/^\.{0,2}$/.test(value)) throw new Error(`Path parameter "${name}" is ${JSON.stringify(value)} for ${template}`);
    return encodeURIComponent(value);
  });
}

function queryString(query: Init["query"]): string {
  if (!query) return "";
  // A list repeats its name, the OpenAPI default, which Discord's spec never overrides.
  const entries = Object.entries(query).flatMap(([name, value]) => (value === undefined ? [] : [value].flat().map((v) => [name, String(v)])));
  return entries.length > 0 ? `?${new URLSearchParams(entries)}` : "";
}

/**
 * What the Transport threw as a {@link TransportError}, leaving out whatever may hold the URL (it can
 * hold the Interaction token): Bun puts it in `path`, workerd in some messages.
 */
function transportError(route: string, error: unknown, params: Record<string, string> = {}): TransportError {
  const tokens = Object.keys(params).filter((name) => name.endsWith("_token"));
  const safe = (text: unknown) => (typeof text === "string" && !text.includes("/") && !tokens.some((name) => text.includes(params[name]!)) ? text : undefined);
  const thrown = (error ?? {}) as Partial<Error> & { code?: unknown };
  // Node's fetch keeps the reason on the cause.
  const cause = (thrown.cause ?? {}) as typeof thrown;
  const message = [safe(thrown.name) ?? "Error", safe(thrown.message), safe(cause.message)].filter(Boolean).join(": ");
  return new TransportError(route, safe(thrown.code) ?? safe(cause.code), message);
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
