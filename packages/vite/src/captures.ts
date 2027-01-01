// What a hoisted handler captures: the bindings of the functions around it (props, locals, loop
// variables, a command handler's c), as the member chains it reads from them. Module-scope bindings
// are not captured: the hoisted handler reaches them directly.
import { HandlerTransformError } from "./errors.ts";
import { declaredFunction, findScope, isFunction, isWrapper, type Node, type Scope, walk } from "./scope.ts";

export interface Capture {
  /** The member chain read, as the id hashes it and the Handler Lock records it: `user.name`. */
  path: string;
  /** What the site reads for it: `user?.name` when the handler may find no `user` there. */
  value: string;
}

/** Whether a name is there without the module declaring it. */
export type IsGlobal = (name: string) => boolean;

// What a runtime a bot runs on has and the one building it may not. `window` and `document` are only
// ever tested for; `require` and the like are for the bundler to judge.
const RUNTIME_GLOBALS = new Set(
  `Bun Deno EdgeRuntime HTMLRewriter WebSocketPair Cloudflare caches navigator scheduler self window document Temporal Iterator Float16Array
  WebSocket EventSource FixedLengthStream IdentityTransformStream URLPattern FinalizationRegistry WeakRef require module exports __dirname __filename`.split(/\s+/),
);
export const isRuntimeGlobal: IsGlobal = (name) => name in globalThis || RUNTIME_GLOBALS.has(name);

interface Read {
  path: string[];
  /** The prefixes after which `?.`, `!` or a type assertion allows nothing to be there. */
  soft: string[];
}

/**
 * `item.id.length` read from `item`: the longest plain member chain, not counting a called method or
 * a property that is written.
 */
function memberChain(id: Node, parents: Node[]): Read {
  const path = [id.name as string];
  const soft: string[] = [];
  let current = id;
  let asserted = false;
  // Whether the first compiler stopped before this point (at a type assertion, or a value assigned
  // from): it then captured what the chain had so far, whole.
  let whole = false;
  for (let i = parents.length - 1; i >= 0; i--) {
    const parent = parents[i]!;
    if (isWrapper(parent) || parent.type === "ChainExpression") {
      asserted ||= isWrapper(parent) && parent.type !== "ParenthesizedExpression";
      whole = true;
      current = parent;
      continue;
    }
    if (parent.type !== "MemberExpression" || parent.object !== current || parent.computed || parent.property.type !== "Identifier") break;
    const user = parents[i - 1];
    if (user?.type === "UpdateExpression" || (user?.type === "AssignmentExpression" && user.left === parent)) break;
    if (isCallee(parent, parents, i - 1)) break;
    whole ||= user?.type === "AssignmentExpression";
    // That worked for one thing, the length of a string, so those ids and their values stay.
    if (whole && parent.property.name === "length") break;
    if (parent.optional || asserted) soft.push(path.join("."));
    asserted = false;
    path.push(parent.property.name);
    current = parent;
  }
  return { path, soft };
}

/** Whether `node` is what a call calls, however it is wrapped: `user.greet()`, `user.greet!()`. */
function isCallee(node: Node, parents: Node[], i: number): boolean {
  const parent = parents[i];
  return !!parent && ((isWrapper(parent) && isCallee(parent, parents, i - 1)) || (parent.type === "CallExpression" && parent.callee === node));
}

/** Whether a function or class field in the closure is what `this`, `super` and `arguments` at a node belong to. */
function ownsThis(parents: Node[], node: Node): boolean {
  for (let i = parents.length - 1, child = node; i >= 0; child = parents[i]!, i--) {
    const parent = parents[i]!;
    if (parent.type === "StaticBlock" || (isFunction(parent) && parent.type !== "ArrowFunctionExpression")) return true;
    if ((parent.type === "PropertyDefinition" || parent.type === "AccessorProperty") && parent.value === child) return true;
  }
  return false;
}

/** `name` where the first compiler found it: past the scopes it did not see it in. */
function findSeen(scopes: Scope[], name: string): number {
  for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i]!.has(name) && !scopes[i]!.late?.has(name)) return i;
  return -1;
}

/** Whether only the scopes the first compiler did not see declare `name`. */
export const isLate = (scopes: Scope[], name: string): boolean => findScope(scopes, name) >= 0 && findSeen(scopes, name) < 0;

export interface CaptureOptions {
  /** The handler, for errors: `onClick`, `named("poll")`. */
  what: string;
  /** The name of a local handler, which may not read itself. */
  self?: string;
  /** Whether a name no enclosing function declares is in the module, or global. */
  isKnown: IsGlobal;
}

/** What a closure reads from the functions around it: shortest member chains, roots read bare whole. */
export function captureLocals(closure: Node, scopes: Scope[], { what, self, isKnown }: CaptureOptions): Capture[] {
  const reads = new Map<string, { real: Read[]; unread: Read[] }>();
  const add = (kind: "real" | "unread", read: Read) => {
    const root = read.path[0]!;
    if (!reads.has(root)) reads.set(root, { real: [], unread: [] });
    reads.get(root)![kind].push(read);
  };
  /**
   * The first compiler captured the outer `name` here, though the handler reads one of its own. The
   * id and the number of values depend on that, so it stays, carrying nothing.
   */
  const unread = (name: string, inner: Scope[], read: () => Read) => {
    const at = findSeen(inner, name);
    if (at < 0 || at >= scopes.length) return;
    const declared = inner[at]!.declared?.get(name);
    if (!declared || !declaredFunction(declared)) add("unread", read());
  };
  const outerThis = (name: string, node: Node) =>
    new HandlerTransformError(
      `The ${what} handler reads ${name} of the function around it, but the handler is hoisted to module scope, where there is none: read what it needs into a const before, and use that in the handler`,
      node.start,
    );
  const unknown = (name: string, node: Node) =>
    new HandlerTransformError(
      `The ${what} handler reads ${name}, which the module neither declares nor imports, and no runtime has: import it, or read a global of your own as globalThis.${name}`,
      node.start,
    );

  walk(
    closure,
    {
      enter(node, parents, inner) {
        if (node.type === "ThisExpression" || node.type === "Super") {
          const name = node.type === "Super" ? "super" : "this";
          if (!ownsThis(parents, node)) throw outerThis(name, node);
        } else if (node.type === "MetaProperty") {
          if (node.meta.name === "new" && !ownsThis(parents, node)) throw outerThis("new.target", node);
          unread(node.property.name, inner, () => ({ path: [node.property.name], soft: [] }));
        } else if (node.type === "JSXOpeningElement") {
          // A tag is a reference too, but a component cannot travel in a custom_id.
          let root = node.name;
          while (root.type === "JSXMemberExpression") root = root.object;
          if (root.type !== "JSXIdentifier" || (root === node.name && /^[a-z]/.test(root.name))) return;
          if (root.name === "this") {
            if (!ownsThis(parents, node)) throw outerThis("this", node);
            return;
          }
          const at = findScope(inner, root.name);
          if (at >= scopes.length) return;
          if (at >= 0) {
            throw new HandlerTransformError(
              `<${jsxName(node.name)}> is defined inside a function, but the ${what} handler rendering it is hoisted to module scope: define ${root.name} at module scope`,
              node.start,
            );
          }
          if (!isKnown(root.name)) throw unknown(root.name, node);
        }
      },
      reference(node, parents, inner) {
        const name: string = node.name;
        const at = findScope(inner, name);
        if (at < 0) {
          if (name === "arguments") {
            if (!ownsThis(parents, node)) throw outerThis("arguments", node);
          } else if (!isKnown(name) && !isTypeof(parents)) throw unknown(name, node);
          return;
        }
        if (at >= scopes.length) {
          if (inner[at]!.late?.has(name)) unread(name, inner, () => memberChain(node, parents));
          return;
        }
        const declared = inner[at]!.declared?.get(name);
        if (declared && declaredFunction(declared)) {
          throw new HandlerTransformError(
            name === self
              ? `${self} is a local handler that names itself, but it is hoisted to module scope, where ${self} is out of reach: render a component that places it`
              : `The ${what} handler reads ${name}, a function declared inside a function, but the handler is hoisted to module scope: declare ${name} inside the handler, or at module scope`,
            node.start,
          );
        }
        add("real", memberChain(node, parents));
      },
    },
    [],
    scopes,
  );
  return [...reads.values()].flatMap(({ real, unread }) => (real.length > 0 ? shortest(real) : shortest(unread).map(({ path }) => ({ path, value: "undefined" }))));
}

/** The chains no other one is the start of, each read as softly as any read of its parts. */
function shortest(reads: Read[]): Capture[] {
  const soft = new Set(reads.flatMap((read) => read.soft));
  const kept: string[] = [];
  const paths = new Set(reads.map((read) => read.path.join(".")));
  for (const path of [...paths].sort((a, b) => a.length - b.length)) if (!kept.some((k) => path === k || path.startsWith(`${k}.`))) kept.push(path);
  return kept.map((path) => {
    const value = path.split(".").reduce((read, key, i, keys) => `${read}${soft.has(keys.slice(0, i).join(".")) ? "?." : "."}${key}`);
    return { path, value };
  });
}

/** `typeof x`, which asks whether there is an `x`. */
const isTypeof = (parents: Node[]) => parents.at(-1)?.type === "UnaryExpression" && parents.at(-1)!.operator === "typeof";

const jsxName = (name: Node): string => (name.type === "JSXMemberExpression" ? `${jsxName(name.object)}.${name.property.name}` : name.name);
