import type { APIMessageComponentInteraction, APIModalSubmitInteraction, RESTPostAPIApplicationCommandsJSONBody } from "discord-api-types/v10";
import type { AnyCommand } from "./command.ts";
import type { AllowedMentions } from "./message-parts.ts";
import type { Context } from "./context.ts";
import { type Credentials, credentialsFromEnv } from "./credentials.ts";
import { routeKey } from "./codec.ts";
import { raceTimer, TIMED_OUT } from "./defer.ts";
import { AppConfigError } from "./errors.ts";
import type { EventContext, EventHandler } from "./events.ts";
import { allowedMentions } from "./jsx/render.ts";
import { createLogger, defaultLogger, type Logger, type LoggerOptions, serializeError } from "./log.ts";
import type { Middleware } from "./middleware.ts";
import { handleInteraction, type HandleOptions, runWork, serverError } from "./pipeline.ts";
import type { Output } from "./response.ts";
import { fetchTransport, type Transport } from "./transport.ts";
import type { BindingsOf, DataOf, Env, MaybePromise, Platform, RegisteredEnv } from "./types.ts";
import { importPublicKey } from "./verify.ts";

export interface AppOptions<E extends Env> {
  /** Credentials, or a loader run once per isolate. Default: `credentialsFromEnv(env)`. */
  credentials?: Credentials | ((env: BindingsOf<E>) => MaybePromise<Credentials>);
  /** Builds the Bot Data once per isolate; `c.data`. */
  data?: (env: BindingsOf<E>) => MaybePromise<DataOf<E>>;
  /**
   * Where core logs, and `c.log`: a Logger (pino's fits), or options for the built-in one
   * (`{ level: "debug", format: "json" }`). Default `createLogger()`: `info` and above.
   */
  logger?: Logger | LoggerOptions;
  /** Oldest accepted signature timestamp, in seconds. Default 300. */
  maxSignatureAge?: number;
  /** Sends REST requests (ADR 0006). Default `fetch`; tests inject a MockTransport. */
  transport?: Transport;
  /** Longest wait for one rate limit window to end, in ms, before a REST request throws `RateLimitedError`. Default 2000. */
  maxRateLimitWait?: number;
  /**
   * Longest wait for the `credentials` or `data` loader, in ms, before the request fails and the
   * next one runs it again. Default 10000.
   */
  loadTimeout?: number;
  /** Longest wait for one REST response, in ms. Default 10000. */
  requestTimeout?: number;
  /**
   * Who the bot's messages may ping: responses, follow-ups and what `c.bot` sends. Default
   * `{ parse: ["users"] }`: never roles or everyone, whatever text a message repeats. A message
   * overrides it: `<Message allowedMentions={..}>`, or `allowed_mentions` beside a REST message.
   */
  allowedMentions?: AllowedMentions;
  /** Path Webhook Events arrive at. Default `/events`. */
  eventsPath?: string;
  /**
   * Auto Defer (ADR 0027): a handler that has not answered `after` ms (default 2000) from the
   * request's arrival gets a Deferred Response, and its answer is edited in. `false` turns it off.
   */
  autoDefer?: { after?: number } | false;
}

/** A Command Definition and the Scope it is synced to (`undefined`: global). */
export interface ScopedDefinition {
  scope: string | undefined;
  definition: RESTPostAPIApplicationCommandsJSONBody;
}

/** Renders what the user sees when a handler throws. At most one per App tree. */
export type ErrorRenderer<E extends Env = RegisteredEnv> = (error: unknown, c: Context<E>) => MaybePromise<Output>;

/**
 * Answers a component or modal submit whose `custom_id` no handler wrote; `undefined` leaves it to
 * the Fallback ("This message is outdated."). At most one per App tree.
 */
export type CustomIdHandler<E extends Env = RegisteredEnv> = (
  c: Context<E, APIMessageComponentInteraction | APIModalSubmitInteraction>,
  customId: string,
) => MaybePromise<Output | undefined>;

/** Anything an App lists. */
export type Route<E extends Env = RegisteredEnv> = AnyCommand<E> | App<E>;

/** A top-level Command with the middleware around it, outermost first. */
export interface RouteEntry<E extends Env = RegisteredEnv> {
  command: AnyCommand<E>;
  chain: Middleware<E>[];
  /** Its Owning Route key, carried in the `custom_id` of handlers its answers render (ADR 0026). */
  route: string;
}

/** The App tree flattened for dispatch. */
export interface Built<E extends Env = RegisteredEnv> {
  /** Keyed by `${type}:${name}`. */
  commands: Map<string, RouteEntry<E>>;
  /** The same entries, keyed by Owning Route key. */
  routes: Map<string, RouteEntry<E>>;
  /** The root App's middleware: for Interactions no Command answers, and every component and modal submit. */
  middleware: Middleware<E>[];
  onError: ErrorRenderer<E> | undefined;
  onCustomId: CustomIdHandler<E> | undefined;
  logger: Logger;
  maxSignatureAge: number;
  transport: Transport;
  maxRateLimitWait: number;
  requestTimeout: number;
  allowedMentions: AllowedMentions | undefined;
  events: EventHandler<E> | undefined;
  eventsPath: string;
  /** Auto Defer's threshold in ms, or undefined when off. */
  autoDeferAfter: number | undefined;
}

/**
 * What a loader returns, loaded once per isolate (ADR 0008): requests that arrive meanwhile share
 * the load, and a failure or a loader that takes too long is not kept.
 */
class Loaded<T> {
  #loading: Promise<T> | undefined;

  get(option: string, load: () => MaybePromise<T>, timeout = 10_000, platform?: Platform): Promise<T> {
    if (this.#loading) return this.#loading;
    const loading = raceTimer((async () => load())(), timeout).then((loaded) => {
      if (loaded === TIMED_OUT) throw new Error(`The App's ${option} loader took longer than ${timeout}ms (loadTimeout)`);
      return loaded;
    });
    this.#loading = loading;
    const settled = loading.then(
      () => {},
      () => void (this.#loading = undefined),
    );
    // Workers end what a request started along with it, and other requests may be waiting for this.
    platform?.waitUntil?.(settled);
    return loading;
  }
}

const INTERNAL = Symbol("composurejs.app");

/** Bumped by every change to any App, so a parent's build never misses a change to an App it routes to. */
let generation = 0;

/**
 * The explicit list of Routes a bot serves, built by chaining (ADR 0001). The single source
 * for dispatch and Sync; Apps nest with {@link App.route}.
 */
export class App<E extends Env = RegisteredEnv> {
  readonly #options: AppOptions<E>;
  readonly #routes: Route<E>[] = [];
  readonly #middleware: Middleware<E>[] = [];
  #onError: ErrorRenderer<E> | undefined;
  #onCustomId: CustomIdHandler<E> | undefined;
  #events: EventHandler<E> | undefined;
  #built: { at: number; built: Built<E> } | undefined;
  readonly #credentials = new Loaded<Credentials>();
  readonly #data = new Loaded<DataOf<E>>();
  #logger: Logger | undefined;

  constructor(options: AppOptions<E> = {}) {
    this.#options = options;
  }

  /** Lists a Command, Group, user/message Command, or the Entry Point. */
  command(command: AnyCommand<E>): this {
    return this.#add(command);
  }

  /** Lists a nested App and everything it lists. */
  route(app: App<E>): this {
    if (app === this) throw new AppConfigError("An App cannot route to itself");
    return this.#add(app);
  }

  /**
   * Adds middleware around every Route this App lists, nested Apps' included (theirs run
   * inside). Middleware runs in the order added, whether added before or after the Routes.
   */
  use(...middleware: Middleware<E>[]): this {
    this.#middleware.push(...middleware);
    generation++;
    return this;
  }

  /** Sets the Error Renderer. At most one App in a tree may set it. */
  onError(renderer: ErrorRenderer<E>): this {
    if (this.#onError) throw new AppConfigError("onError is already set on this App");
    this.#onError = renderer;
    generation++;
    return this;
  }

  /**
   * Answers clicks, selections and modal submits whose `custom_id` no handler wrote: buttons sent by
   * the bot before it used composurejs, and `customId` props. Return `undefined` for one it does not
   * know. Ids of handlers, removed ones included, never get here, except a removed `named()` handler
   * sent outside any Command. Runs inside the root App's middleware. At most one App in a tree may set it.
   *
   * ```ts
   * app.onCustomId((c, id) => (id.startsWith("vote_") ? vote(c, id.slice(5)) : undefined))
   * ```
   */
  onCustomId(handler: CustomIdHandler<E>): this {
    if (this.#onCustomId) throw new AppConfigError("onCustomId is already set on this App");
    this.#onCustomId = handler;
    generation++;
    return this;
  }

  /** Answers Webhook Events (ACKed at once, handled as Background Work). At most one App in a tree may set it. */
  events(handler: EventHandler<E>): this {
    if (this.#events) throw new AppConfigError("events is already set on this App");
    this.#events = handler;
    generation++;
    return this;
  }

  /** The Command Definitions this tree publishes, with their Scope (none: global). What Sync makes Discord match. */
  definitions(): ScopedDefinition[] {
    return [...this.#build().commands.values()].map(({ command }) => ({ scope: command.topLevel.scope, definition: command.definition() }));
  }

  /** Builds the tree and throws an {@link AppConfigError} for any rule it breaks. Ship it in a test. */
  check(): void {
    this.#build();
  }

  /** Answers one platform request: verify, parse, dispatch, render (ADR 0007). */
  readonly fetch = async (request: Request, env?: BindingsOf<E>, platform?: Platform): Promise<Response> => {
    const receivedAt = Date.now();
    try {
      return await handleInteraction(this, request, { ...this.#loaders((env ?? {}) as BindingsOf<E>, platform), receivedAt });
    } catch (error) {
      this.#log().error({ msg: "Answering the request failed", error: serializeError(error) });
      return serverError();
    }
  };

  /**
   * Runs `fn` outside any request, for scheduled work: a cron trigger, a timer, a queue. Its `c` is
   * the one Webhook Events get (`c.env`, `c.data`, `c.log`, `c.bot`, `c.waitUntil`), with this App's
   * Logger, Transport and REST options, and the Credentials and Bot Data its requests share.
   * Resolves to what `fn` returns; a failure is logged once and rejects, so the scheduler sees it.
   *
   * On Workers, next to `fetch`:
   *
   * ```ts
   * export default {
   *   fetch: app.fetch,
   *   scheduled: (_event, env, ctx) => app.run(env, ctx, (c) => createMessage(c.bot, CHANNEL, "Good morning")),
   * } satisfies ExportedHandler<Bindings>
   * ```
   *
   * On Node and Bun, from any timer. Without a platform, it resolves once `c.waitUntil`'s work is done too:
   *
   * ```ts
   * const daily = () => app.run(process.env, undefined, (c) => createMessage(c.bot, CHANNEL, "Good morning"))
   * setInterval(() => daily().catch(() => {}), 24 * 60 * 60 * 1000) // already logged
   * ```
   */
  async run<T>(env: BindingsOf<E>, platform: Platform | undefined, fn: (c: EventContext<E>) => MaybePromise<T>): Promise<T> {
    return runWork(this, this.#loaders(env, platform), fn);
  }

  /**
   * For a server at startup: resolves the Credentials before a request needs them (without loading
   * Bot Data) and logs what is wrong. Never rejects: a failure is not cached, so the next request
   * tries again.
   * @internal
   */
  async checkCredentials(env: BindingsOf<E>): Promise<void> {
    try {
      await importPublicKey((await this.#loadCredentials(env)).publicKey);
    } catch (error) {
      this.#log().error({ msg: "No usable Credentials; every Interaction is answered with 500 until they load", error: serializeError(error) });
    }
  }

  /** @internal */
  get [INTERNAL]() {
    return { build: () => this.#build(), log: () => this.#log(), loadData: (env: BindingsOf<E>) => this.#loadData(env) };
  }

  /** The env and platform given, and this App's loaders, cached per isolate, on them. */
  #loaders(env: BindingsOf<E>, platform: Platform | undefined): HandleOptions<E> {
    return {
      credentials: () => this.#loadCredentials(env, platform),
      loadData: () => this.#data.get("data", () => this.#loadData(env), this.#options.loadTimeout, platform),
      env,
      platform,
    };
  }

  #add(route: Route<E>): this {
    this.#routes.push(route);
    generation++;
    return this;
  }

  #log(): Logger {
    const { logger } = this.#options;
    return (this.#logger ??= logger === undefined ? defaultLogger() : typeof (logger as Logger).error === "function" ? (logger as Logger) : createLogger(logger as LoggerOptions));
  }

  #loadCredentials(env: BindingsOf<E>, platform?: Platform): MaybePromise<Credentials> {
    const { credentials = credentialsFromEnv, loadTimeout } = this.#options;
    return typeof credentials === "function" ? this.#credentials.get("credentials", () => credentials(env), loadTimeout, platform) : credentials;
  }

  async #loadData(env: BindingsOf<E>): Promise<DataOf<E>> {
    return (await this.#options.data?.(env)) as DataOf<E>;
  }

  #build(): Built<E> {
    if (this.#built?.at === generation) return this.#built.built;
    const logger = this.#log();
    const built: Built<E> = {
      commands: new Map(),
      routes: new Map(),
      middleware: [...this.#middleware],
      onError: undefined,
      onCustomId: undefined,
      logger,
      maxSignatureAge: this.#options.maxSignatureAge ?? 300,
      transport: this.#options.transport ?? fetchTransport,
      maxRateLimitWait: this.#options.maxRateLimitWait ?? 2000,
      requestTimeout: this.#options.requestTimeout ?? 10_000,
      allowedMentions: checkMentions(this.#options.allowedMentions),
      events: undefined,
      eventsPath: this.#options.eventsPath ?? "/events",
      autoDeferAfter: this.#options.autoDefer === false ? undefined : (this.#options.autoDefer?.after ?? 2000),
    };
    const seen = new Map<string, string>();
    let onErrorAt: string | undefined;
    let onCustomIdAt: string | undefined;
    let eventsAt: string | undefined;
    let entryPoint: { name: string; at: string } | undefined;

    const visit = (app: App<E>, path: string, stack: Set<App<E>>, outer: Middleware<E>[]) => {
      if (stack.has(app)) throw new AppConfigError(`${path}: Apps route to each other in a cycle`);
      stack.add(app);
      const chain = [...outer, ...app.#middleware];
      if (app !== this && (app.#options.credentials || app.#options.data)) {
        logger.warn({ msg: "credentials and data on a nested App are ignored; set them on the root App", path });
      }
      if (app.#onError) {
        if (onErrorAt) throw new AppConfigError(`onError is set twice in one App tree: at ${onErrorAt} and at ${path}`);
        onErrorAt = path;
        built.onError = app.#onError;
      }
      if (app.#onCustomId) {
        if (onCustomIdAt) throw new AppConfigError(`onCustomId is set twice in one App tree: at ${onCustomIdAt} and at ${path}`);
        onCustomIdAt = path;
        built.onCustomId = app.#onCustomId;
      }
      if (app.#events) {
        // A bot has one events URL (composure-rs ADR 0013).
        if (eventsAt) throw new AppConfigError(`events is set twice in one App tree: at ${eventsAt} and at ${path}`);
        eventsAt = path;
        built.events = app.#events;
      }
      app.#routes.forEach((route, index) => {
        const at = `${path}.route[${index}]`;
        if (route instanceof App) return visit(route, at, stack, chain);
        const key = `${route.type}:${route.name}`;
        const first = seen.get(key);
        if (first) throw new AppConfigError(`${describe(route)} is listed twice: at ${first} and at ${at}`);
        seen.set(key, at);
        if (route.kind === "entryPoint") {
          if (entryPoint) throw new AppConfigError(`An app has one Entry Point: "${entryPoint.name}" is at ${entryPoint.at} and "${route.name}" at ${at}`);
          entryPoint = { name: route.name, at };
        }
        const entry = { command: route, chain, route: routeKey(route.type, route.name) };
        const clash = built.routes.get(entry.route);
        if (clash) throw new AppConfigError(`${describe(clash.command)} and ${describe(route)} share an Owning Route key; rename one`);
        built.commands.set(key, entry);
        built.routes.set(entry.route, entry);
      });
      stack.delete(app);
    };
    visit(this, "app", new Set(), []);
    this.#built = { at: generation, built };
    return built;
  }
}

function checkMentions(mentions: AllowedMentions | undefined): AllowedMentions | undefined {
  try {
    if (mentions) allowedMentions(mentions);
  } catch (error) {
    throw new AppConfigError(`new App({ allowedMentions }): ${(error as Error).message}`);
  }
  return mentions;
}

function describe(command: AnyCommand<any>): string {
  if (command.kind === "user") return `User Command "${command.name}"`;
  if (command.kind === "message") return `Message Command "${command.name}"`;
  if (command.kind === "entryPoint") return `Entry Point "${command.name}"`;
  return `Command "/${command.name}"`;
}

/** @internal Pipeline and testing access to an App's build and loaders. */
export function internals<E extends Env>(app: App<E>) {
  return app[INTERNAL];
}
