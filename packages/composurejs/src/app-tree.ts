// The App tree (ADR 0001): what an App and the Apps it routes to list, checked as a whole and
// flattened into what dispatch reads.
import type { App, AppOptions, CustomIdHandler, ErrorRenderer, Route } from "./app.ts";
import { routeKey } from "./codec.ts";
import type { AnyCommand } from "./command.ts";
import { AppConfigError } from "./errors.ts";
import type { EventHandler } from "./events.ts";
import { allowedMentions } from "./jsx/render.ts";
import type { Logger } from "./log.ts";
import type { AllowedMentions } from "./message-parts.ts";
import type { Middleware } from "./middleware.ts";
import { fetchTransport, type Transport } from "./transport.ts";
import type { Env, RegisteredEnv } from "./types.ts";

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
  /** The root App's middleware: for Interactions that belong to no Command. */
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

/** What at most one App in a tree may set: a bot has one Error Renderer, one events URL, and one answer for an id nobody knows. */
const ONCE = ["onError", "onCustomId", "events"] as const;
export type Once = (typeof ONCE)[number];

/** What one App was given by chaining. */
export interface Listing<E extends Env> {
  options: AppOptions<E>;
  routes: Route<E>[];
  middleware: Middleware<E>[];
  onError?: ErrorRenderer<E> | undefined;
  onCustomId?: CustomIdHandler<E> | undefined;
  events?: EventHandler<E> | undefined;
}

/**
 * Flattens `root` and every App it routes to, checking the rules that span the tree; throws an
 * {@link AppConfigError} naming the path of what breaks one. `listingOf` reads an App's Listing.
 */
export function buildTree<E extends Env>(root: App<E>, listingOf: (app: App<E>) => Listing<E>, logger: Logger): Built<E> {
  const { options, middleware } = listingOf(root);
  const built: Built<E> = {
    commands: new Map(),
    routes: new Map(),
    middleware: [...middleware],
    onError: undefined,
    onCustomId: undefined,
    logger,
    maxSignatureAge: options.maxSignatureAge ?? 300,
    transport: options.transport ?? fetchTransport,
    maxRateLimitWait: options.maxRateLimitWait ?? 2000,
    requestTimeout: options.requestTimeout ?? 10_000,
    allowedMentions: checkMentions(options.allowedMentions),
    events: undefined,
    eventsPath: options.eventsPath ?? "/events",
    autoDeferAfter: options.autoDefer === false ? undefined : (options.autoDefer?.after ?? 2000),
  };
  /** Where each Command, and what an App tree sets {@link ONCE}, was first seen. */
  const seen = new Map<string, string>();
  let entryPoint: { name: string; at: string } | undefined;

  const visit = (app: App<E>, path: string, stack: Set<App<E>>, outer: Middleware<E>[]) => {
    if (stack.has(app)) throw new AppConfigError(`${path}: Apps route to each other in a cycle`);
    stack.add(app);
    const listing = listingOf(app);
    const chain = [...outer, ...listing.middleware];
    if (app !== root && (listing.options.credentials || listing.options.data)) {
      logger.warn({ msg: "credentials and data on a nested App are ignored; set them on the root App", path });
    }
    for (const key of ONCE) {
      if (!listing[key]) continue;
      const first = seen.get(key);
      if (first) throw new AppConfigError(`${key} is set twice in one App tree: at ${first} and at ${path}`);
      seen.set(key, path);
      built[key] = listing[key] as never;
    }
    listing.routes.forEach((route, index) => {
      const at = `${path}.route[${index}]`;
      if (!("kind" in route)) return visit(route, at, stack, chain);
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
  visit(root, "app", new Set(), []);
  return built;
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
