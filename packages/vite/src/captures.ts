// What a hoisted handler captures: the bindings of the functions around it (props, locals, loop
// variables, a command handler's c), as the member chains it reads from them. Module-scope bindings
// are not captured: the hoisted handler reaches them directly.
import { HandlerTransformError } from "./errors.ts";
import { declaredFunction, findScope, type Node, type Scope, walk } from "./scope.ts";

/** `item.id.length` read from `item`: the longest plain member chain, not counting a called method. */
function memberChain(id: Node, parents: Node[]): string[] {
  const path = [id.name as string];
  let current = id;
  for (let i = parents.length - 1; i >= 0; i--) {
    const parent = parents[i]!;
    if (parent.type !== "MemberExpression" || parent.object !== current || parent.computed || parent.property.type !== "Identifier") break;
    const grand = parents[i - 1];
    if (grand && grand.type === "CallExpression" && grand.callee === parent) break;
    if (grand && (grand.type === "AssignmentExpression" || grand.type === "UpdateExpression")) break;
    path.push(parent.property.name);
    current = parent;
  }
  return path;
}

function rootOfJsxMember(name: Node): Node | undefined {
  let at = name;
  while (at.type === "JSXMemberExpression") at = at.object;
  return at;
}

/**
 * What a closure reads from the functions around it: shortest member chains, roots read bare whole.
 * `self` is the name of a local handler, which may not read itself.
 */
export function captureLocals(closure: Node, scopes: Scope[], what: string, self?: string): string[] {
  const chains = new Map<string, string[]>();
  walk(
    closure,
    {
      // A tag is a reference too, but a component cannot travel in a custom_id.
      enter(node, _parents, inner) {
        if (node.type !== "JSXOpeningElement") return;
        const root = node.name.type === "JSXMemberExpression" ? rootOfJsxMember(node.name) : node.name;
        if (root?.type !== "JSXIdentifier" || !/^[A-Z]/.test(root.name)) return;
        const at = findScope(inner, root.name);
        if (at >= 0 && at < scopes.length) {
          throw new HandlerTransformError(
            `<${root.name}> is defined inside a function, but the ${what} handler rendering it is hoisted to module scope: define ${root.name} at module scope`,
            node.start,
          );
        }
      },
      reference(node, parents, inner) {
        const at = findScope(inner, node.name);
        // Declared in the closure itself, or module scope / global: not a capture.
        if (at < 0 || at >= scopes.length) return;
        const declared = inner[at]!.declared?.get(node.name);
        if (declared && declaredFunction(declared)) {
          throw new HandlerTransformError(
            node.name === self
              ? `${self} is a local handler that names itself, but it is hoisted to module scope, where ${self} is out of reach: render a component that places it`
              : `The ${what} handler reads ${node.name}, a function declared inside a function, but the handler is hoisted to module scope: declare ${node.name} inside the handler, or at module scope`,
            node.start,
          );
        }
        const list = chains.get(node.name) ?? [];
        list.push(memberChain(node, parents).join("."));
        chains.set(node.name, list);
      },
    },
    [],
    scopes,
  );
  const locals: string[] = [];
  for (const list of chains.values()) {
    const kept: string[] = [];
    for (const path of [...new Set(list)].sort((a, b) => a.length - b.length)) if (!kept.some((k) => path === k || path.startsWith(`${k}.`))) kept.push(path);
    locals.push(...kept);
  }
  return locals;
}
