// Inline Handler hoisting (composurejs ADR 0015). Every onClick / onSelect / onSubmit written as a
// function, in any module, moves to module scope under a stable id, and its site becomes a
// reference bound to the values the closure reads from the functions around it (captures.ts).
// Three steps: collect the sites, give them ids, emit the code.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import MagicString, { type SourceMap } from "magic-string";
import { parseSync } from "oxc-parser";
import { captureLocals } from "./captures.ts";
import { HandlerTransformError } from "./errors.ts";
import { declaredFunction, findScope, isFunction, type Node, type Scope, unwrap, walk } from "./scope.ts";

export { HandlerTransformError } from "./errors.ts";

/** One handler a module ships: its id, where it is, and what it captures (the Handler Lock records these). */
export interface ShippedHandler {
  id: string;
  where: string;
  captures: string[];
}

export interface TransformResult {
  code: string;
  map: SourceMap;
  /** The module's handlers, in source order. */
  handlers: ShippedHandler[];
}

const HANDLER_ATTRS = new Set(["onClick", "onSelect", "onSubmit"]);
/** Ids given with named(); generated ids start with `_`, so the two never collide. */
const NAMED_ID = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,31}$/;

interface SiteBase {
  /** The handler's code, copied into its hoisted `make`. */
  closure: Node;
  /** The named declarations around it, and its position among the handlers there: both are in its id. */
  owner: string;
  ordinal: number;
  attr: string;
  /** Member chains of enclosing-function bindings the closure reads (`count`, `item.id`). */
  captures: string[];
}

/** A handler in the module, by how it is written. */
type Site = SiteBase &
  (
    | { kind: "inline" }
    /** `named("id", fn)`: the reference replaces the whole `call`. */
    | { kind: "named"; name: string; call: Node }
    /** A module-level or imported name: wrapped when it holds a function, passed on when it already holds a reference. */
    | { kind: "reference" }
    /** A local declaration an `on*` prop names, tagged where it is declared: in place, or at the top of `block` for a function declaration. */
    | { kind: "local"; name: string; block?: Node }
  );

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
  if (!/\bon(?:Click|Select|Submit)\b|\bnamed\s*\(/.test(code)) return undefined;
  const program = parse();
  if (!program) return undefined;
  const sites = collectSites(program, code);
  if (sites.length === 0) return undefined;

  const file = relativePath(id, options.root);
  const ids = sites.map((site) => (site.kind === "named" ? site.name : generatedId(file, site)));
  const handlers = sites.map((site, i) => ({ id: ids[i]!, where: `${file}: ${site.owner}`, captures: site.captures }));
  const s = emit(code, program, sites, handlers);
  return { code: s.toString(), map: s.generateMap({ hires: true, source: id, includeContent: true }), handlers };
}

/** Every handler in the module, in source order. */
function collectSites(program: Node, code: string): Site[] {
  const isNamed = namedCalls(program);
  const sites: Site[] = [];
  const ordinals = new Map<string, number>();
  const position = (key: string) => {
    const ordinal = ordinals.get(key) ?? 0;
    ordinals.set(key, ordinal + 1);
    return ordinal;
  };
  const tagged = new Set<Node>();

  /** `onClick={go}` naming a local: its declaration is tagged once, however many props name it. */
  const local = (leaf: Node, scopes: Scope[], at: number, attr: string) => {
    const scope = scopes[at]!;
    const declared = scope.declared?.get(leaf.name);
    if (declared?.kind === "const" && declared.node.init && isNamed(unwrap(declared.node.init))) return;
    const fn = declared && declaredFunction(declared);
    if (!fn) {
      throw new HandlerTransformError(
        `${attr}={${leaf.name}}: ${leaf.name} is a local variable that does not hold a function written there, so it cannot be hoisted. Write the handler inline, as a local const or function, at module scope, or use named("id", ..)`,
        leaf.start,
      );
    }
    if (declared.kind !== "const" && declared.kind !== "function") {
      throw new HandlerTransformError(`${attr}={${leaf.name}}: ${leaf.name} is declared with ${declared.kind}; declare the handler with const`, leaf.start);
    }
    if (tagged.has(fn)) return;
    tagged.add(fn);
    const base = ownerOf(scope.parents!);
    const owner = base === "(module)" ? leaf.name : `${base}.${leaf.name}`;
    sites.push({
      kind: "local",
      closure: fn,
      name: leaf.name,
      ...(declared.kind === "function" && { block: scope.block! }),
      owner,
      // A local counts apart from the handlers in its body, which share its owner.
      ordinal: position(`${owner}|local`),
      attr: "local",
      captures: captureLocals(fn, scopes.slice(0, at + 1), leaf.name, leaf.name),
    });
  };

  const prop = (leaf: Node, attr: string, owner: string, scopes: Scope[]) => {
    if (isFunction(leaf)) {
      sites.push({ kind: "inline", closure: leaf, owner, ordinal: position(owner), attr, captures: captureLocals(leaf, scopes, attr) });
    } else if (leaf.type === "Identifier") {
      const at = findScope(scopes, leaf.name);
      // Module scope, an import or a global: wrapped as a handler with no captures.
      if (at < 0) {
        if (leaf.name !== "undefined") sites.push({ kind: "reference", closure: leaf, owner, ordinal: position(owner), attr, captures: [] });
      }
      // A parameter (a handler prop passed through a wrapper component) already holds a reference.
      else if (!scopes[at]!.params?.has(leaf.name)) local(leaf, scopes, at, attr);
    } else if (leaf.type === "CallExpression" && !isNamed(leaf)) {
      throw new HandlerTransformError(
        `${attr}={${code.slice(leaf.callee.start, leaf.callee.end)}(..)}: a handler made by a call cannot be hoisted. Write it inline, define it at module scope, or use named("id", ..)`,
        leaf.start,
      );
    }
  };

  walk(program, {
    enter(node, parents, scopes) {
      if (node.type === "JSXAttribute" && node.name.type === "JSXIdentifier" && HANDLER_ATTRS.has(node.name.name) && node.value?.type === "JSXExpressionContainer") {
        const owner = ownerOf(parents);
        for (const leaf of handlerLeaves(node.value.expression)) prop(leaf, node.name.name, owner, scopes);
      } else if (isNamed(node)) {
        const { name, fn } = namedArguments(node);
        if (sites.some((s) => s.kind === "named" && s.name === name)) throw new HandlerTransformError(`named("${name}") is used twice in this module`, node.start);
        const owner = ownerOf(parents);
        sites.push({ kind: "named", name, call: node, closure: fn, owner, ordinal: position(owner), attr: "named", captures: captureLocals(fn, scopes, `named("${name}")`) });
      }
    },
  });
  return sites;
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
  if (!NAMED_ID.test(name)) throw new HandlerTransformError(`named("${name}", ..): ids are 1-32 letters, digits, "_" or "-", not starting with "_"`, call.start);
  if (!fn || !isFunction(fn)) throw new HandlerTransformError(`named("${name}", ..) needs the handler written inline`, call.start);
  return { name, fn };
}

/** Never change what this hashes: generated ids are in the buttons of messages already sent (test/ids.test.ts). */
const generatedId = (file: string, { owner, ordinal, attr, captures }: Site): string =>
  `_${createHash("sha256")
    .update(`${file}|${owner}|${ordinal}|${attr}|${captures.join(",")}`)
    .digest("base64url")
    .slice(0, 7)}`;

/** The module with each site's handler hoisted after the imports. */
function emit(code: string, program: Node, sites: Site[], handlers: ShippedHandler[]): MagicString {
  const s = new MagicString(code);
  // Innermost first, so a handler that returns markup with handlers carries them rewritten. A local
  // stays where it is declared, tagged with its reference; its Captures are read when it renders.
  const replaced = (site: Site) => (site.kind === "named" ? site.call : site.closure);
  const order = sites.map((_, i) => i).sort((a, b) => replaced(sites[b]!).start - replaced(sites[a]!).start);
  const decls: string[] = [];
  for (const i of order) {
    const site = sites[i]!;
    const { id, where } = handlers[i]!;
    const ref = `__composure_h${i}`;
    const closure = s.slice(site.closure.start, site.closure.end);
    const values = `[${site.captures.join(", ")}]`;
    const { start, end } = replaced(site);
    if (site.kind === "local") {
      if (site.block) s.appendLeft(site.block.start + 1, ` ${ref}.local(${site.name}, () => ${values});`);
      else s.overwrite(start, end, `${ref}.local(${closure}, () => ${values})`);
    } else if (site.kind === "reference") s.overwrite(start, end, `(typeof ${closure} === "function" ? ${ref}.bind(${values}) : ${closure})`);
    else s.overwrite(start, end, `${ref}.bind(${values})`);
    const roots = [...new Set(site.captures.map((path) => path.split(".")[0]!))];
    decls[i] =
      `const ${ref} = __composure_handler(${JSON.stringify(id)}, ${JSON.stringify(site.captures)}, (${roots.length > 0 ? `{ ${roots.join(", ")} }` : ""}) => (${closure}), ${JSON.stringify(where)});`;
  }
  const header = `\nimport { __handler as __composure_handler } from "composurejs";\n${decls.join("\n")}\n`;
  const lastImport = (program.body as Node[]).findLast((n) => n.type === "ImportDeclaration");
  if (lastImport) s.appendLeft(lastImport.end, header);
  else s.prepend(header);
  return s;
}

/**
 * The expressions a handler prop can take its value from: both branches of `?:`, the right side of
 * `&&`, both sides of `||` and `??`, through parentheses and type assertions.
 */
function handlerLeaves(expr: Node): Node[] {
  switch (expr.type) {
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
      return handlerLeaves(expr.expression);
    case "ConditionalExpression":
      return [...handlerLeaves(expr.consequent), ...handlerLeaves(expr.alternate)];
    case "LogicalExpression":
      return expr.operator === "&&" ? handlerLeaves(expr.right) : [...handlerLeaves(expr.left), ...handlerLeaves(expr.right)];
  }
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

export function relativePath(id: string, root: string | undefined): string {
  const file = id.replace(/\\/g, "/");
  const base = root?.replace(/\\/g, "/").replace(/\/?$/, "/");
  return base && file.startsWith(base) ? file.slice(base.length) : file;
}
