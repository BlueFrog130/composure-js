// Lexical scopes over an ESTree program: which names each function and block declares, and which
// identifiers are references. What the handler compiler builds on (captures.ts, transform.ts).

export type Node = { type: string; start: number; end: number; [key: string]: any };

const SKIP_KEYS = new Set(["type", "start", "end", "range", "loc", "typeAnnotation", "returnType", "typeParameters", "typeArguments", "decorators"]);

export function children(node: Node): [key: string, child: Node][] {
  const out: [string, Node][] = [];
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const v of value) if (v && typeof v.type === "string") out.push([key, v]);
    } else if (value && typeof value.type === "string") out.push([key, value]);
  }
  return out;
}

/** Names a binding pattern declares. */
function patternNames(pattern: Node | null | undefined, out: string[] = []): string[] {
  if (!pattern) return out;
  switch (pattern.type) {
    case "Identifier":
      out.push(pattern.name);
      break;
    case "ObjectPattern":
      for (const p of pattern.properties) patternNames(p.type === "RestElement" ? p.argument : p.value, out);
      break;
    case "ArrayPattern":
      for (const e of pattern.elements) patternNames(e, out);
      break;
    case "AssignmentPattern":
      patternNames(pattern.left, out);
      break;
    case "RestElement":
      patternNames(pattern.argument, out);
      break;
    case "TSParameterProperty":
      patternNames(pattern.parameter, out);
      break;
  }
  return out;
}

export const isFunction = (n: Node) => n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression";

/** A name a block's statement binds to one value: `const go = ..`, `function go() {}`. */
export interface Declared {
  kind: string;
  /** The VariableDeclarator or FunctionDeclaration. */
  node: Node;
}

/** Declarations hoisted to the top of a block or function body; `declared` collects the single-name ones. */
function blockDeclarations(statements: Node[], declared?: Map<string, Declared>): string[] {
  const out: string[] = [];
  for (let s of statements) {
    if (s.type === "ExportNamedDeclaration" && s.declaration) s = s.declaration;
    if (s.type === "VariableDeclaration") {
      for (const d of s.declarations) {
        patternNames(d.id, out);
        if (d.id.type === "Identifier") declared?.set(d.id.name, { kind: s.kind, node: d });
      }
    } else if ((s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") && s.id) {
      out.push(s.id.name);
      if (s.type === "FunctionDeclaration") declared?.set(s.id.name, { kind: "function", node: s });
    }
  }
  return out;
}

/**
 * Names declared in one scope; `params` are the enclosing function's parameters. A block (or a
 * function's block body) also keeps its `declared` bindings, itself, and the nodes around it.
 */
export type Scope = Set<string> & { params?: Set<string>; declared?: Map<string, Declared>; block?: Node; parents?: Node[] };

export const unwrap = (expr: Node): Node =>
  expr.type === "ParenthesizedExpression" || expr.type === "TSAsExpression" || expr.type === "TSSatisfiesExpression" || expr.type === "TSNonNullExpression"
    ? unwrap(expr.expression)
    : expr;

/** The function a local declaration holds as written (`const go = (c) => ..`, `function go() {}`), if any. */
export const declaredFunction = (d: Declared): Node | undefined =>
  d.kind === "function" ? d.node : d.node.init && isFunction(unwrap(d.node.init)) ? unwrap(d.node.init) : undefined;

export interface Visitor {
  /** Return false to skip the node's children. */
  enter?(node: Node, parents: Node[], scopes: Scope[]): boolean | void;
  reference?(node: Node, parents: Node[], scopes: Scope[]): void;
}

/** Walks `node` tracking lexical scopes; reports identifier references. */
export function walk(node: Node, visitor: Visitor, parents: Node[] = [], scopes: Scope[] = []): void {
  if (visitor.enter?.(node, parents, scopes) === false) return;
  const inner = [...parents, node];

  if (isFunction(node)) {
    const scope: Scope = new Set();
    scope.params = new Set(node.params.flatMap((p: Node) => patternNames(p, [])));
    if (node.type === "FunctionExpression" && node.id) scope.add(node.id.name);
    for (const n of scope.params) scope.add(n);
    const body = node.body;
    if (body.type === "BlockStatement") {
      Object.assign(scope, { declared: new Map(), block: body, parents: inner });
      blockDeclarations(body.body, scope.declared).forEach((n) => scope.add(n));
    }
    const next = [...scopes, scope];
    for (const p of node.params) walkPattern(p, visitor, inner, next);
    if (body.type === "BlockStatement") for (const s of body.body) walk(s, visitor, [...inner, body], next);
    else walk(body, visitor, inner, next);
    return;
  }
  if (node.type === "BlockStatement" || node.type === "StaticBlock") {
    const declared = new Map<string, Declared>();
    const next = [...scopes, Object.assign(new Set(blockDeclarations(node.body, declared)), { declared, block: node, parents: inner })];
    for (const s of node.body) walk(s, visitor, inner, next);
    return;
  }
  if (node.type === "ForStatement" || node.type === "ForInStatement" || node.type === "ForOfStatement") {
    const head = node.type === "ForStatement" ? node.init : node.left;
    const scope: Scope = new Set(head?.type === "VariableDeclaration" ? head.declarations.flatMap((d: Node) => patternNames(d.id)) : []);
    const next = [...scopes, scope];
    for (const [, child] of children(node)) walk(child, visitor, inner, next);
    return;
  }
  if (node.type === "CatchClause") {
    const next = [...scopes, new Set(patternNames(node.param))];
    if (node.param) walkPattern(node.param, visitor, inner, next);
    walk(node.body, visitor, inner, next);
    return;
  }
  if (node.type === "VariableDeclarator") {
    walkPattern(node.id, visitor, inner, scopes);
    if (node.init) walk(node.init, visitor, inner, scopes);
    return;
  }
  if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") {
    // name declared by the enclosing block
  }
  if (node.type === "Identifier") {
    if (isReference(node, parents[parents.length - 1])) visitor.reference?.(node, parents, scopes);
    return;
  }
  if (node.type.startsWith("TS")) {
    // Types are erased: only expressions wrapped in `x as T`, `x!`, `x satisfies T` matter.
    if (node.expression) walk(node.expression, visitor, inner, scopes);
    return;
  }
  if (node.type === "LabeledStatement" || node.type === "BreakStatement" || node.type === "ContinueStatement") {
    if (node.body) walk(node.body, visitor, inner, scopes);
    return;
  }
  for (const [, child] of children(node)) walk(child, visitor, inner, scopes);
}

/** Patterns declare names, but their defaults and computed keys are expressions. */
function walkPattern(pattern: Node | null, visitor: Visitor, parents: Node[], scopes: Scope[]): void {
  if (!pattern) return;
  const inner = [...parents, pattern];
  switch (pattern.type) {
    case "ObjectPattern":
      for (const p of pattern.properties) {
        if (p.type === "RestElement") walkPattern(p.argument, visitor, inner, scopes);
        else {
          if (p.computed) walk(p.key, visitor, inner, scopes);
          walkPattern(p.value, visitor, [...inner, p], scopes);
        }
      }
      break;
    case "ArrayPattern":
      for (const e of pattern.elements) walkPattern(e, visitor, inner, scopes);
      break;
    case "AssignmentPattern":
      walkPattern(pattern.left, visitor, inner, scopes);
      walk(pattern.right, visitor, inner, scopes);
      break;
    case "RestElement":
      walkPattern(pattern.argument, visitor, inner, scopes);
      break;
    case "TSParameterProperty":
      walkPattern(pattern.parameter, visitor, inner, scopes);
      break;
    default:
      if (pattern.type !== "Identifier") walk(pattern, visitor, parents, scopes);
  }
}

function isReference(node: Node, parent: Node | undefined): boolean {
  if (!parent) return true;
  switch (parent.type) {
    case "MemberExpression":
      return parent.object === node || parent.computed;
    case "Property":
      return parent.value === node || (parent.computed && parent.key === node);
    case "MethodDefinition":
    case "PropertyDefinition":
    case "AccessorProperty":
      return parent.computed && parent.key === node;
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "ExportSpecifier":
      return false;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ClassDeclaration":
    case "ClassExpression":
      return parent.id !== node;
  }
  return true;
}

export const findScope = (scopes: Scope[], name: string) => {
  for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i]!.has(name)) return i;
  return -1;
};
