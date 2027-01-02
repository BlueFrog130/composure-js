// Which Form each `onSubmit` answers (composurejs ADR 0028): a submit is checked against the Form as
// the running code defines it, so the hoisted handler must know it without a modal being rendered.
import { declaredFunction, findScope, handlerLeaves, type Node, type Scope, walk } from "./transform.ts";

/**
 * The Form of every handler written in the `onSubmit` of a tag with `form={..}`, as source text by
 * the handler's start. Only Forms named at module scope (`feedback`, `forms.feedback`): one made
 * where the modal renders is out of the hoisted handler's reach, and its choices may be one user's.
 */
export function modalForms(program: Node): Map<number, string | undefined> {
  const forms = new Map<number, string | undefined>();
  walk(program, {
    enter(node, parents, scopes) {
      if (node.type !== "JSXAttribute" || node.name.name !== "onSubmit" || node.value?.type !== "JSXExpressionContainer") return;
      const form = formOf(parents.at(-1)!, scopes);
      for (const leaf of handlerLeaves(node.value.expression)) {
        const start = handlerStart(leaf, scopes);
        // A local handler that modals with different Forms name has none for sure.
        forms.set(start, forms.has(start) && forms.get(start) !== form ? undefined : form);
      }
    },
  });
  return forms;
}

function formOf(tag: Node, scopes: Scope[]): string | undefined {
  // A spread may hold another form.
  if (tag.attributes.some((a: Node) => a.type === "JSXSpreadAttribute")) return undefined;
  let at: Node | undefined = tag.attributes.find((a: Node) => a.name.name === "form")?.value?.expression;
  const path: string[] = [];
  while (at?.type === "MemberExpression" && !at.computed) {
    path.unshift(at.property.name);
    at = at.object as Node;
  }
  return at?.type === "Identifier" && findScope(scopes, at.name) < 0 ? [at.name, ...path].join(".") : undefined;
}

/** Where the function behind one `onSubmit` expression starts: itself, a local's declaration, `named()`'s argument, or the name of a module-level one. */
function handlerStart(leaf: Node, scopes: Scope[]): number {
  if (leaf.type === "CallExpression") return leaf.arguments[1]?.start ?? leaf.start;
  const declared = leaf.type === "Identifier" ? scopes[findScope(scopes, leaf.name)]?.declared?.get(leaf.name) : undefined;
  return ((declared && declaredFunction(declared)) ?? leaf).start;
}
