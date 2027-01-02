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

/** A name a block's statement binds: `const go = ..`, `const { go } = ..`, `function go() {}`. */
export interface Declared {
  /** `const`, `let`, `var` or `function`. */
  kind: string;
  /** The VariableDeclarator or FunctionDeclaration. */
  node: Node;
}

/** Names declared in one scope. */
export type Scope = Set<string> & {
  /** The enclosing function's parameters, in a function's scope. */
  params?: Set<string>;
  /** What the variables and functions of a block (or a function's block body) are declared as. */
  declared?: Map<string, Declared>;
  /** Where a statement runs before the rest of that block: after its `{`, or at the start of each `case`. */
  tops?: number[];
  /** The nodes around that block. */
  parents?: Node[];
  /**
   * The names the first release of the compiler did not see. Ids depend on what it saw (captures.ts),
   * so what these change is kept apart.
   */
  late?: Set<string>;
};

/** What a block's own statements declare. */
function blockScope(statements: Node[], tops: number[], parents: Node[]): Scope & Required<Pick<Scope, "declared" | "late">> {
  const scope = Object.assign(new Set<string>(), { declared: new Map<string, Declared>(), late: new Set<string>(), tops, parents });
  for (let s of statements) {
    if (s.type === "ExportNamedDeclaration" && s.declaration) s = s.declaration;
    if (s.type === "VariableDeclaration") {
      for (const d of s.declarations) {
        for (const name of patternNames(d.id)) scope.add(name).declared.set(name, { kind: s.kind, node: d });
      }
    } else if ((s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") && s.id) {
      scope.add(s.id.name);
      if (s.type === "FunctionDeclaration") scope.declared.set(s.id.name, { kind: "function", node: s });
    } else if (s.type === "TSEnumDeclaration") {
      scope.add(s.id.name);
      scope.late.add(s.id.name);
    }
  }
  return scope;
}

/** `var`s anywhere in `nodes`, which belong to the function around them. */
function* nestedVars(nodes: Node[]): Generator<Node> {
  for (const node of nodes) {
    if (isFunction(node) || node.type === "ClassDeclaration" || node.type === "ClassExpression") continue;
    if (node.type === "VariableDeclaration" && node.kind === "var") yield* node.declarations;
    yield* nestedVars(children(node).map(([, child]) => child));
  }
}

/** Every name a module declares or imports at its top level, including what it only `declare`s. */
export function moduleNames(program: Node): Set<string> {
  const names = new Set<string>();
  const visit = (statements: Node[]) => {
    for (let s of statements) {
      if ((s.type === "ExportNamedDeclaration" || s.type === "ExportDefaultDeclaration") && s.declaration) s = s.declaration;
      if (s.type === "ImportDeclaration") for (const spec of s.specifiers) names.add(spec.local.name);
      else if (s.type === "VariableDeclaration") for (const d of s.declarations) patternNames(d.id).forEach((name) => names.add(name));
      else if (s.type === "TSModuleDeclaration" && s.global) visit(s.body.body);
      else if (s.id?.type === "Identifier") names.add(s.id.name);
    }
  };
  visit(program.body);
  for (const d of nestedVars(program.body)) patternNames(d.id).forEach((name) => names.add(name));
  return names;
}

/** `(x)`, `x as T`, `x!`: the same value as the expression they hold. */
export const isWrapper = ({ type }: Node): boolean =>
  type === "ParenthesizedExpression" ||
  type === "TSAsExpression" ||
  type === "TSSatisfiesExpression" ||
  type === "TSNonNullExpression" ||
  type === "TSTypeAssertion" ||
  type === "TSInstantiationExpression";

export const unwrap = (expr: Node): Node => (isWrapper(expr) ? unwrap(expr.expression) : expr);

/**
 * The expressions a handler prop can take its value from: both branches of `?:`, the right side of
 * `&&`, both sides of `||` and `??`, through parentheses and type assertions.
 */
export function handlerLeaves(expr: Node): Node[] {
  if (isWrapper(expr)) return handlerLeaves(expr.expression);
  if (expr.type === "ConditionalExpression") return [...handlerLeaves(expr.consequent), ...handlerLeaves(expr.alternate)];
  if (expr.type === "LogicalExpression") return expr.operator === "&&" ? handlerLeaves(expr.right) : [...handlerLeaves(expr.left), ...handlerLeaves(expr.right)];
  return [expr];
}

/** The function a local declaration holds as written (`const go = (c) => ..`, `function go() {}`), if any. */
export function declaredFunction({ kind, node }: Declared): Node | undefined {
  if (kind === "function") return node;
  const value = node.id.type === "Identifier" && node.init ? unwrap(node.init) : undefined;
  return value && isFunction(value) ? value : undefined;
}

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
    const params = new Set<string>(node.params.flatMap((p: Node) => patternNames(p)));
    const names = node.type === "FunctionExpression" && node.id ? [node.id.name, ...params] : [...params];
    const body = node.body;
    let scope: Scope = new Set(names);
    if (body.type === "BlockStatement") {
      const block = blockScope(body.body, [body.start + 1], inner);
      for (const name of names) block.add(name);
      for (const d of nestedVars(body.body)) {
        for (const name of patternNames(d.id).filter((n) => !block.has(n))) {
          block.add(name).late.add(name);
          block.declared.set(name, { kind: "var", node: d });
        }
      }
      scope = block;
    }
    scope.params = params;
    const next = [...scopes, scope];
    for (const p of node.params) walkPattern(p, visitor, inner, next);
    if (body.type === "BlockStatement") for (const s of body.body) walk(s, visitor, [...inner, body], next);
    else walk(body, visitor, inner, next);
    return;
  }
  if (node.type === "BlockStatement" || node.type === "StaticBlock") {
    const next = [...scopes, blockScope(node.body, [node.start + 1], inner)];
    for (const s of node.body) walk(s, visitor, inner, next);
    return;
  }
  if (node.type === "SwitchStatement") {
    walk(node.discriminant, visitor, inner, scopes);
    // One block for every `case`; the statements before the first one that runs are in none.
    const bodies: Node[][] = node.cases.map((c: Node) => c.consequent);
    const scope = blockScope(
      bodies.flat(),
      bodies.flatMap(([first]) => (first ? [first.start] : [])),
      inner,
    );
    scope.late = new Set(scope);
    for (const c of node.cases) walk(c, visitor, inner, [...scopes, scope]);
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
  // A class expression's name is only known inside it.
  if (node.type === "ClassExpression" && node.id) {
    const name: Scope = new Set([node.id.name]);
    name.late = new Set(name);
    scopes = [...scopes, name];
  }
  if (node.type === "TSEnumDeclaration") {
    const members: Node[] = node.body.members;
    const next = [...scopes, new Set(members.map((m) => String(m.id.name ?? m.id.value)))];
    for (const m of members) if (m.initializer) walk(m.initializer, visitor, [...inner, m], next);
    return;
  }
  // `import.meta`, `new.target`: neither part is a name.
  if (node.type === "MetaProperty") return;
  if (node.type === "Identifier") {
    if (isReference(node, parents[parents.length - 1])) visitor.reference?.(node, parents, scopes);
    return;
  }
  if (node.type.startsWith("TS")) {
    // Types are erased: only expressions wrapped in `x as T`, `x!`, `x satisfies T` matter.
    if (isWrapper(node)) walk(node.expression, visitor, inner, scopes);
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
      return parent.computed && parent.key === node;
    case "PropertyDefinition":
    case "AccessorProperty":
      return parent.value === node || (parent.computed && parent.key === node);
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
