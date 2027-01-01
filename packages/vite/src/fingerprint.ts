// What a handler does, as a short hash, for the Handler Lock (ADR 0035) to tell a handler that was
// edited from one that took over another's id. Hashes the syntax tree, not the text, so a formatter
// changes nothing: whitespace, quotes, semicolons, parentheses, trailing commas, comments and types
// (none of which reach the running code) are not in it, and JSX text counts as it renders.
import { createHash } from "node:crypto";
import type { Node } from "./scope.ts";

/** Nodes that only say something about types, or nothing. */
const ERASED = new Set(["EmptyStatement", "JSXEmptyExpression", "TSTypeAliasDeclaration", "TSInterfaceDeclaration", "TSDeclareFunction"]);
/** `x as T`, `(x)`: the same value as what they wrap. */
const WRAPPERS = new Set(["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "TSInstantiationExpression"]);
const SKIPPED = new Set(["type", "start", "end", "range", "loc", "raw", "typeAnnotation", "returnType", "typeParameters", "typeArguments", "superTypeArguments", "implements"]);

export function fingerprint(handler: Node): string {
  return createHash("sha256")
    .update(JSON.stringify(shape(handler)))
    .digest("base64url")
    .slice(0, 8);
}

type Shape = string | number | boolean | Shape[];

function shape(node: Node): Shape {
  if (WRAPPERS.has(node.type)) return shape(node.expression);
  switch (node.type) {
    case "Identifier":
    case "JSXIdentifier":
      return [node.type, node.name];
    case "Literal":
      return ["Literal", typeof node.value, node.regex ? `/${node.regex.pattern}/${node.regex.flags}` : String(node.bigint ?? node.value)];
    case "TemplateElement":
      return ["TemplateElement", node.value.cooked ?? node.value.raw];
    case "JSXExpressionContainer":
      // `a={"x"}` is `a="x"`.
      return shape(node.expression);
    case "JSXElement":
      return ["JSXElement", shape(node.openingElement), jsxChildren(node.children)];
    case "JSXFragment":
      return ["JSXFragment", jsxChildren(node.children)];
  }
  const out: Shape[] = [node.type];
  // `{ "a": 1 }` is `{ a: 1 }`.
  const plainKey = node.key && !node.computed && node.key.type !== "PrivateIdentifier";
  for (const key of Object.keys(node).sort()) {
    const value = node[key];
    // Left out with what is empty, so a parser version that adds a flag changes nothing.
    if (SKIPPED.has(key) || value === null || value === undefined || value === false) continue;
    if (key === "key" && plainKey) out.push(key, String(value.name ?? value.value));
    else if (Array.isArray(value)) {
      const items = value.flatMap((v) => (v === null ? ["hole"] : ERASED.has(v.type) ? [] : [shape(v)]));
      if (items.length > 0) out.push(key, items);
    } else if (typeof value === "object") out.push(key, shape(value));
    else out.push(key, value as string | number | boolean);
  }
  return out;
}

/** Children as JSX compiles them: lines trimmed and joined, `{" "}` the same as a space, comments gone. */
function jsxChildren(children: Node[]): Shape[] {
  const out: Shape[] = [];
  let text = "";
  const flush = () => {
    if (text !== "") out.push(text);
    text = "";
  };
  for (const child of children) {
    if (child.type === "JSXText") {
      const lines = (child.value as string).split(/\r\n|\n|\r/);
      text += lines
        .map((line, i) => {
          const start = i === 0 ? line : line.replace(/^[ \t]+/, "");
          return i === lines.length - 1 ? start : start.replace(/[ \t]+$/, "");
        })
        .filter((line) => line !== "")
        .join(" ");
    } else if (child.type === "JSXExpressionContainer" && ERASED.has(child.expression.type)) continue;
    else if (child.type === "JSXExpressionContainer" && typeof child.expression.value === "string") text += child.expression.value;
    else {
      flush();
      out.push(shape(child));
    }
  }
  flush();
  return out;
}
