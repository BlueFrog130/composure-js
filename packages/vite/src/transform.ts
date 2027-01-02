// Inline Handler hoisting (composurejs ADR 0015). Every onClick / onSelect / onSubmit written as a
// function, in any module, moves to module scope under a stable id, and its site becomes a
// reference bound to the values the closure reads from the functions around it (captures.ts). On any
// other on* prop a function stays one, tagged with its reference (ADR 0036).
// Three steps: collect the sites, give them ids, emit the code.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import MagicString, { Bundle, type SourceMap } from "magic-string";
import { parseSync } from "oxc-parser";
import { type Capture, captureLocals, type IsGlobal, isLate, isRuntimeGlobal } from "./captures.ts";
import { HandlerTransformError } from "./errors.ts";
import { fingerprint } from "./fingerprint.ts";
import { type HandlerLock, LOCK_FILE } from "./lock.ts";
import { type Declared, declaredFunction, findScope, isFunction, isWrapper, moduleNames, type Node, type Scope, unwrap, walk } from "./scope.ts";

export { HandlerTransformError } from "./errors.ts";

/** One handler a module ships, as the Handler Lock compares it (lock.ts). */
export interface ShippedHandler {
  id: string;
  /** `file: owner`. */
  where: string;
  captures: string[];
  /** What it does: {@link fingerprint}. */
  hash: string;
  /** Whether `named()` gave the id. */
  named: boolean;
  /** The handlers it is counted with, and its position there, which a generated id stands for. */
  series: string;
  ordinal: number;
  /** `file:line:column`, for messages. */
  at: string;
}

export interface TransformResult {
  code: string;
  map: SourceMap;
  /** The module's handlers, in source order. */
  handlers: ShippedHandler[];
}

const HANDLER_ATTRS = new Set(["onClick", "onSelect", "onSubmit"]);
/** Any other: a component's own, which it may pass on as a handler or call while it renders (ADR 0036). */
const CALLBACK_ATTR = /^on[A-Z]/;
/** Ids given with named(); generated ids start with `_`, so the two never collide. */
const NAMED_ID = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,31}$/;
/** A generated id, which named() takes to keep a handler's id where it moved to. */
const GENERATED_ID = /^_[A-Za-z0-9_-]{7}$/;

interface SiteBase {
  /** The handler's code, copied into its hoisted `make`. */
  closure: Node;
  /** The named declarations around it, and its position among the handlers there: both are in its id. */
  owner: string;
  /** What its position is counted in: the owner, or its own count for local handlers. */
  series: string;
  ordinal: number;
  attr: string;
  /** What the closure reads of the functions around it. */
  captures: Capture[];
}

/** A function that stays where it is, tagged with its reference. */
type Local = {
  kind: "local";
  /** For a function declaration, its name, and the `tops` of its block, where it is tagged. Else it is tagged in place. */
  declared?: { name: string; tops: number[] };
};

/** A handler in the module, by how it is written. */
type Site = SiteBase &
  (
    | { kind: "inline" }
    /** `named("id", fn)`: the reference replaces the whole `call`. */
    | { kind: "named"; name: string; call: Node }
    /**
     * A module-level or imported name: wrapped when it holds a function, passed on when it already
     * holds a reference. `callback`: wrapped in a function that can still be called.
     */
    | { kind: "reference"; callback?: true }
    /** A local declaration an `on*` prop names, or a function on a component's own one. */
    | Local
  );

/** A function on a component's own prop that cannot be a handler, which only matters if it is used as one. */
type Blocked = Local & { closure: Node; why: HandlerTransformError };

/** The module's ESTree program; undefined when it does not parse (the real compiler reports it). */
export function parseModule(code: string, id: string): Node | undefined {
  const { program, errors } = parseSync(id, code);
  return errors.length > 0 ? undefined : (program as unknown as Node);
}

const loaded = new Map<string, { mtime: number; program: Node | undefined }>();

/**
 * The program of the module at `path` on disk, for the placement check to follow a function
 * component into (ADR 0032); undefined when there is none or it does not parse. Cached until the
 * file changes.
 */
export function loadModule(path: string): Node | undefined {
  try {
    const { mtimeMs } = statSync(path);
    const cached = loaded.get(path);
    if (cached && cached.mtime === mtimeMs) return cached.program;
    const program = parseModule(readFileSync(path, "utf8"), path);
    loaded.set(path, { mtime: mtimeMs, program });
    return program;
  } catch {
    return undefined;
  }
}

export interface TransformOptions {
  /** Generated ids hash the module path relative to this (Vite's root). */
  root?: string;
  /** The Handler Lock, to check generated ids given to `named()` against. Unset, or without a lock: any is taken. */
  locked?: () => HandlerLock | undefined;
  /** Names that are there without the module declaring them. Default: the globals of the runtimes a bot runs on. */
  isGlobal?: IsGlobal;
}

/**
 * Hoists every Inline Handler in one module (ADR 0015): `onClick` / `onSelect` / `onSubmit`
 * written as a function, and `named("id", fn)`. Each becomes a module-level
 * `__composure_handler(id, captures, make)`, and its site becomes `ref.bind([captured values])`.
 * Undefined when the module has none.
 */
export function transformHandlers(
  code: string,
  id: string,
  options: TransformOptions = {},
  parse: () => Node | undefined = () => parseModule(code, id),
): TransformResult | undefined {
  if (!/\bon[A-Z]|\bnamed\b/.test(code)) return undefined;
  const program = parse();
  if (!program) return undefined;
  const { sites, blocked } = collectSites(program, code, options);
  if (sites.length + blocked.length === 0) return undefined;

  const file = relativePath(id, options.root);
  const given = new Set(sites.flatMap((site) => (site.kind === "named" ? site.name : [])));
  const handlers = sites.map((site): ShippedHandler => {
    const named = site.kind === "named";
    const { line, column } = lineColumn(code, site.closure.start);
    return {
      id: named ? site.name : generatedId(file, site, given),
      where: `${file}: ${site.owner}`,
      captures: site.captures.map(({ path }) => path),
      hash: fingerprint(site.closure),
      named,
      series: site.series,
      ordinal: site.ordinal,
      at: `${file}:${line}:${column}`,
    };
  });
  const output = emit(
    code,
    id,
    program,
    sites,
    handlers,
    blocked.map((site) => ({ ...site, why: located(file, code, site.why.pos, site.why.message) })),
  );
  return { code: output.toString(), map: output.generateMap({ hires: true, includeContent: true }), handlers };
}

/** Every handler in the module, in source order, save those found `later`. */
function collectSites(program: Node, code: string, { locked = () => undefined, isGlobal = isRuntimeGlobal }: TransformOptions): { sites: Site[]; blocked: Blocked[] } {
  const isNamed = namedCalls(program);
  const names = moduleNames(program);
  const isKnown = (name: string) => names.has(name) || isGlobal(name);
  const sites: Site[] = [];
  const blocked: Blocked[] = [];
  const ordinals = new Map<string, number>();
  const position = (series: string) => {
    const ordinal = ordinals.get(series) ?? 0;
    ordinals.set(series, ordinal + 1);
    return { series, ordinal };
  };
  /** Sites the first compiler did not find, counted after those it did, whose positions are in live ids. */
  const later: (() => void)[] = [];
  const tagged = new Set<Node>();

  /** `onClick={go}` naming a local: its declaration is tagged once, however many props name it. */
  const local = (leaf: Node, scopes: Scope[], at: number, attr: string) => {
    const scope = scopes[at]!;
    const declared = scope.declared?.get(leaf.name);
    if (declared?.kind === "const" && declared.node.init && isNamed(unwrap(declared.node.init))) return;
    const passedOn = declared && isFromParameter(declared, scopes.slice(0, at + 1));
    const fn = declared && declaredFunction(declared);
    if (!fn && !passedOn) {
      throw new HandlerTransformError(
        `${attr}={${leaf.name}}: ${leaf.name} is a local variable that does not hold a function written there, so it cannot be hoisted. Write the handler inline, as a local const or function, at module scope, or use named("id", ..)`,
        leaf.start,
      );
    }
    if (declared.kind !== "const" && declared.kind !== "function") {
      throw new HandlerTransformError(`${attr}={${leaf.name}}: ${leaf.name} is declared with ${declared.kind}; declare the handler with const`, leaf.start);
    }
    if (fn) tagLocal(declared, fn, leaf.name, scopes, at);
  };

  const tagLocal = ({ kind }: Declared, fn: Node, name: string, scopes: Scope[], at: number) => {
    if (tagged.has(fn)) return;
    const scope = scopes[at]!;
    const captures = captureLocals(fn, scopes.slice(0, at + 1), { what: name, self: name, isKnown });
    tagged.add(fn);
    const base = ownerOf(scope.parents!);
    const owner = base === "(module)" ? name : `${base}.${name}`;
    sites.push({
      kind: "local",
      closure: fn,
      ...(kind === "function" && { declared: { name, tops: scope.tops! } }),
      owner,
      // A local counts apart from the handlers in its body, which share its owner.
      ...position(`${owner}|local`),
      attr: "local",
      captures,
    });
  };

  const prop = (leaf: Node, attr: string, owner: string, scopes: Scope[]) => {
    if (isFunction(leaf)) {
      sites.push({ kind: "inline", closure: leaf, owner, ...position(owner), attr, captures: captureLocals(leaf, scopes, { what: attr, isKnown }) });
    } else if (leaf.type === "Identifier") {
      const at = findScope(scopes, leaf.name);
      // Module scope, an import or a global: wrapped as a handler with no captures.
      if (at < 0) {
        if (leaf.name === "undefined") return;
        if (!isKnown(leaf.name)) throw new HandlerTransformError(`${attr}={${leaf.name}}: the module neither declares nor imports ${leaf.name}`, leaf.start);
        sites.push({ kind: "reference", closure: leaf, owner, ...position(owner), attr, captures: [] });
      }
      // A parameter (a handler prop passed through a wrapper component) already holds a reference.
      else if (scopes[at]!.params?.has(leaf.name)) return;
      else if (isLate(scopes, leaf.name)) {
        // The first compiler took it for a module-level name, so the handlers after it count it.
        position(owner);
        later.push(() => local(leaf, scopes, at, attr));
      } else local(leaf, scopes, at, attr);
    } else if (leaf.type === "CallExpression" && !isNamed(leaf)) {
      throw new HandlerTransformError(
        `${attr}={${code.slice(leaf.callee.start, leaf.callee.end)}(..)}: a handler made by a call cannot be hoisted. Write it inline, define it at module scope, or use named("id", ..)`,
        leaf.start,
      );
    }
  };

  /**
   * A function on a component's own `on*` prop. Whether it is a handler shows when it is placed on a
   * tag, so nothing here is an error: one that cannot be hoisted is tagged with the reason.
   */
  const callback = (leaf: Node, attr: string, owner: string, scopes: Scope[]) => {
    const orBlocked = (fn: Node, local: Omit<Local, "kind">, add: () => void) => {
      try {
        add();
      } catch (error) {
        if (!(error instanceof HandlerTransformError)) throw error;
        if (!tagged.has(fn)) blocked.push({ kind: "local", closure: fn, ...local, why: error });
        tagged.add(fn);
      }
    };
    // Counted apart, so adding one shifts no handler that is there.
    const counted = () => position(`${owner}|callback`);
    if (isFunction(leaf)) {
      orBlocked(leaf, {}, () => {
        const captures = captureLocals(leaf, scopes, { what: attr, isKnown });
        sites.push({ kind: "local", closure: leaf, owner, ...counted(), attr, captures });
      });
    } else if (leaf.type === "Identifier") {
      const at = findScope(scopes, leaf.name);
      if (at < 0) {
        if (names.has(leaf.name)) sites.push({ kind: "reference", callback: true, closure: leaf, owner, ...counted(), attr, captures: [] });
        return;
      }
      const declared = scopes[at]!.declared?.get(leaf.name);
      const fn = declared && declaredFunction(declared);
      if (!fn || (declared.kind !== "const" && declared.kind !== "function")) return;
      const local = declared.kind === "function" ? { declared: { name: leaf.name, tops: scopes[at]!.tops! } } : {};
      orBlocked(fn, local, () => tagLocal(declared, fn, leaf.name, scopes, at));
    }
  };

  walk(program, {
    enter(node, parents, scopes) {
      if (node.type === "JSXAttribute" && node.name.type === "JSXIdentifier" && node.value?.type === "JSXExpressionContainer") {
        const attr: string = node.name.name;
        const owner = ownerOf(parents);
        if (HANDLER_ATTRS.has(attr)) for (const leaf of handlerLeaves(node.value.expression)) prop(leaf, attr, owner, scopes);
        // `<input onInput>` is another library's: composurejs has no lowercase tags.
        else if (CALLBACK_ATTR.test(attr) && !isIntrinsic(parents.at(-1)!)) {
          for (const leaf of handlerLeaves(node.value.expression)) later.push(() => callback(leaf, attr, owner, scopes));
        }
      } else if (isNamed(node)) {
        const { name, fn } = namedArguments(node);
        if (sites.some((s) => s.kind === "named" && s.name === name)) throw new HandlerTransformError(`named("${name}") is used twice in this module`, node.start);
        const owner = ownerOf(parents);
        const captures = captureLocals(fn, scopes, { what: `named("${name}")`, isKnown });
        const pinned = GENERATED_ID.test(name) ? pinnedCaptures(name, captures, locked(), node) : captures;
        sites.push({ kind: "named", name, call: node, closure: fn, owner, ...position(owner), attr: "named", captures: pinned });
      }
    },
  });
  for (const add of later) add();
  return { sites, blocked };
}

const isIntrinsic = ({ name }: Node) => name.type === "JSXNamespacedName" || (name.type === "JSXIdentifier" && /^[a-z]/.test(name.name));

/**
 * `const { onClick } = props`, `const go = props.onClick`: a handler prop by another name, which
 * holds a reference like the prop does.
 */
function isFromParameter({ kind, node }: Declared, scopes: Scope[]): boolean {
  if (kind === "function" || !node.init) return false;
  let from = unwrap(node.init);
  while (from.type === "MemberExpression" || from.type === "ChainExpression") from = unwrap(from.type === "MemberExpression" ? from.object : from.expression);
  if (from.type !== "Identifier") return false;
  const at = findScope(scopes, from.name);
  if (at < 0) return false;
  const declared = scopes[at]!.declared?.get(from.name);
  return scopes[at]!.params?.has(from.name) || (!!declared && declared.node !== node && isFromParameter(declared, scopes.slice(0, at + 1)));
}

/** Whether a node calls composurejs's `named`, as the module imports it. */
function namedCalls(program: Node): (node: Node) => boolean {
  const names = new Set<string>();
  const namespaces = new Set<string>();
  for (const s of program.body as Node[]) {
    if (s.type !== "ImportDeclaration" || s.source.value !== "composurejs" || s.importKind === "type") continue;
    for (const spec of s.specifiers) {
      if (spec.type === "ImportSpecifier" && (spec.imported.name ?? spec.imported.value) === "named") names.add(spec.local.name);
      if (spec.type === "ImportNamespaceSpecifier") namespaces.add(spec.local.name);
    }
  }
  return ({ type, callee }) =>
    type === "CallExpression" &&
    ((callee.type === "Identifier" && names.has(callee.name)) ||
      (callee.type === "MemberExpression" && !callee.computed && callee.object.type === "Identifier" && namespaces.has(callee.object.name) && callee.property.name === "named"));
}

/** The id and function of a `named("id", fn)` call. */
function namedArguments(call: Node): { name: string; fn: Node } {
  const [nameArg, fn] = call.arguments as Node[];
  const name =
    nameArg?.type === "Literal" && typeof nameArg.value === "string"
      ? nameArg.value
      : nameArg?.type === "TemplateLiteral" && nameArg.expressions.length === 0
        ? (nameArg.quasis[0].value.cooked as string)
        : undefined;
  if (name === undefined) throw new HandlerTransformError("named() needs a string literal id", call.start);
  if (!NAMED_ID.test(name) && !GENERATED_ID.test(name))
    throw new HandlerTransformError(`named("${name}", ..): ids are 1-32 letters, digits, "_" or "-", not starting with "_"`, call.start);
  if (!fn || !isFunction(fn)) throw new HandlerTransformError(`named("${name}", ..) needs the handler written inline`, call.start);
  return { name, fn };
}

/**
 * For `named("_gSRbP8h", fn)`, a handler keeping the id it was generated with: the captures in the
 * lock's order, which the custom_ids already sent have. Throws when they could not be decoded.
 */
function pinnedCaptures(id: string, captures: Capture[], lock: HandlerLock | undefined, call: Node): Capture[] {
  if (!lock) return captures;
  const entry = lock[id];
  if (!entry) {
    throw new HandlerTransformError(
      `named("${id}", ..): ids starting with "_" are generated, and ${LOCK_FILE} does not list this one, so no button carries it. Choose an id of your own, or restore its entry from version control`,
      call.start,
    );
  }
  const ordered = entry.captures.flatMap((path) => captures.find((c) => c.path === path) ?? []);
  if (ordered.length === entry.captures.length && ordered.length === captures.length) return ordered;
  throw new HandlerTransformError(
    `named("${id}", ..) captures [${captures.map((c) => c.path).join(", ")}], but the buttons already sent with this id carry [${entry.captures.join(", ")}] (${LOCK_FILE}), so they would not decode. Read exactly those values, or give the handler an id of its own`,
    call.start,
  );
}

/**
 * Never change what this hashes: generated ids are in the buttons of messages already sent
 * (test/ids.test.ts). Only an id `given` to another handler in the module by name is passed over,
 * for the handler that took the position that one was generated for.
 */
function generatedId(file: string, { owner, ordinal, attr, captures }: Site, given: Set<string>): string {
  const key = `${file}|${owner}|${ordinal}|${attr}|${captures.map((c) => c.path).join(",")}`;
  const hashed = (text: string) => `_${createHash("sha256").update(text).digest("base64url").slice(0, 7)}`;
  let id = hashed(key);
  for (let n = 2; given.has(id); n++) id = hashed(`${key}|${n}`);
  return id;
}

/**
 * The module with each site's handler hoisted after the imports. It is put together from pieces of
 * the module rather than copied text, so that all of it, hoisted or in place, keeps its position in
 * the source map: an error in a handler points at where it was written.
 */
function emit(code: string, id: string, program: Node, sites: Site[], handlers: ShippedHandler[], blocked: (Local & { closure: Node; why: string })[]): Bundle {
  const s = new MagicString(code);
  const hoisted: MagicString[] = [];
  const edits = blocked.map((site) => ({ at: site.closure.start, apply: () => tag(s, site, "__composure_unhoistable", JSON.stringify(site.why)) }));
  sites.forEach((site, i) => {
    const { start, end } = site.kind === "named" ? site.call : site.closure;
    const ref = `__composure_h${i}`;
    const values = `[${site.captures.map((c) => c.value).join(", ")}]`;
    const bound = `${ref}.bind(${values})`;
    const apply = () => {
      hoisted[i] = hoist(s, site, handlers[i]!, ref);
      if (site.kind === "local") tag(s, site, `${ref}.local`, `() => ${values}`);
      else if (site.kind === "reference") {
        const name: string = site.closure.name;
        const wrapped = site.callback ? `${ref}.local((...args) => ${name}(...args), () => [])` : bound;
        s.prependRight(start, `(typeof ${name} === "function" ? ${wrapped} : `).appendLeft(end, ")");
      } else s.overwrite(start, end, bound);
    };
    edits.push({ at: start, apply });
  });
  // Innermost first, so a handler that returns markup with handlers carries them rewritten.
  for (const { apply } of edits.sort((a, b) => b.at - a.at)) apply();

  const output = new Bundle({ separator: "" });
  const add = (content: MagicString) => output.addSource({ filename: id, content });
  const split = (program.body as Node[]).findLast((n) => n.type === "ImportDeclaration")?.end ?? 0;
  const imports = [hoisted.length > 0 && "__handler as __composure_handler", blocked.length > 0 && "__unhoistable as __composure_unhoistable"].filter(Boolean);
  const header = `\nimport { ${imports.join(", ")} } from "composurejs";\n`;
  if (split > 0) add(s.snip(0, split).append(header));
  else output.prepend(header);
  hoisted.forEach(add);
  add(split > 0 ? s.snip(split, code.length) : s);
  return output;
}

/** The module-level `__handler(..)` of a site, around its code as it is in `s` now. */
function hoist(s: MagicString, { closure, captures }: Site, { id, where }: ShippedHandler, ref: string): MagicString {
  const roots = [...new Set(captures.map(({ path }) => path.split(".")[0]!))];
  // With its `?.`, so a click does not find a `user` where there was none.
  const paths = captures.map(({ path, value }) => (value === "undefined" ? path : value));
  const params = roots.length > 0 ? `{ ${roots.join(", ")} }` : "";
  return s
    .snip(closure.start, closure.end)
    .prepend(`const ${ref} = __composure_handler(${JSON.stringify(id)}, ${JSON.stringify(paths)}, (${params}) => (`)
    .append(`), ${JSON.stringify(where)});\n`);
}

/** Calls `fn(theFunction, arg)`, which returns it, on a function that stays: around it, or for a declaration at the top of its block. */
function tag(s: MagicString, { closure, declared }: Local & { closure: Node }, fn: string, arg: string): void {
  if (declared) for (const at of declared.tops) s.appendLeft(at, ` ${fn}(${declared.name}, ${arg});`);
  else s.prependRight(closure.start, `${fn}(`).appendLeft(closure.end, `, ${arg})`);
}

/**
 * The expressions a handler prop can take its value from: both branches of `?:`, the right side of
 * `&&`, both sides of `||` and `??`, through parentheses and type assertions.
 */
function handlerLeaves(expr: Node): Node[] {
  if (isWrapper(expr)) return handlerLeaves(expr.expression);
  if (expr.type === "ConditionalExpression") return [...handlerLeaves(expr.consequent), ...handlerLeaves(expr.alternate)];
  if (expr.type === "LogicalExpression") return expr.operator === "&&" ? handlerLeaves(expr.right) : [...handlerLeaves(expr.left), ...handlerLeaves(expr.right)];
  return [expr];
}

/** `Counter`, `cookie.handler`, `Shop.render`: the named declarations around a handler. */
function ownerOf(parents: Node[]): string {
  const names: string[] = [];
  for (const p of parents) {
    if ((p.type === "FunctionDeclaration" || p.type === "ClassDeclaration" || p.type === "FunctionExpression") && p.id) names.push(p.id.name);
    else if (p.type === "VariableDeclarator" && p.id.type === "Identifier") names.push(p.id.name);
    else if ((p.type === "Property" || p.type === "MethodDefinition" || p.type === "PropertyDefinition") && !p.computed) names.push(String(p.key.name ?? p.key.value));
    else if (p.type === "ExportDefaultDeclaration") names.push("default");
  }
  return names.join(".") || "(module)";
}

/** `message` after the place it is about, `file:line:column: `. */
export function located(file: string, code: string, pos: number, message: string): string {
  const { line, column } = lineColumn(code, pos);
  return `${file}:${line}:${column}: ${message}`;
}

/** Line and column from 1, as editors and terminals count. */
function lineColumn(code: string, pos: number): { line: number; column: number } {
  const before = code.slice(0, pos);
  return { line: before.split("\n").length, column: pos - before.lastIndexOf("\n") };
}

export function relativePath(id: string, root: string | undefined): string {
  const file = id.replace(/\\/g, "/");
  const base = root?.replace(/\\/g, "/").replace(/\/?$/, "/");
  return base && file.startsWith(base) ? file.slice(base.length) : file;
}
