// The scope walker on its own: which names it finds, and which identifiers it reports as read.
import { describe, expect, test } from "vitest";
import { findScope, moduleNames, type Node, walk } from "../src/scope.ts";
import { parseModule } from "../src/transform.ts";

const parse = (code: string): Node => parseModule(code, "a.tsx")!;

/** Each read in `code` as `name:depth`, the depth of the scope that declares it (`-` for none). */
function reads(code: string): string[] {
  const out: string[] = [];
  walk(parse(code), { reference: (node, _parents, scopes) => void out.push(`${node.name}:${findScope(scopes, node.name)}`.replace(":-1", ":-")) });
  return out;
}

describe("walk", () => {
  test.each([
    ["parameters, patterns and defaults", `(a, { b, c: d = a }, [e], ...f) => [a, b, d, e, f, c]`, ["a:0", "a:0", "b:0", "d:0", "e:0", "f:0", "c:-"]],
    ["a block's own names", `() => { { const x = 1; x } x }`, ["x:1", "x:-"]],
    ["a loop variable", `() => { for (const x of xs) x; x }`, ["xs:-", "x:1", "x:-"]],
    ["a catch parameter", `() => { try {} catch (e) { e } }`, ["e:1"]],
    ["one scope for every case of a switch", `(k) => { switch (k) { case 1: const a = 1; default: a } a }`, ["k:0", "a:1", "a:-"]],
    ["a switch's subject is outside it", `(k) => { switch (k) { default: const k = 1; k } }`, ["k:0", "k:1"]],
    ["var in a block, a loop, a case: the function's", `() => { if (1) { var a } for (var b of []) {} switch (1) { case 1: var c } return [a, b, c] }`, ["a:0", "b:0", "c:0"]],
    ["var in a nested function stays there", `() => { (() => { var a })(); a }`, ["a:-"]],
    ["functions, classes and enums by name", `() => { return [f, C, E]; function f() {} class C {} enum E { A } }`, ["f:0", "C:0", "E:0"]],
    ["enum members inside the enum", `(x) => { enum E { A = x, B = A } }`, ["x:0", "A:1"]],
    ["a class expression's name inside it", `() => { const K = class Inner { m() { Inner } }; Inner }`, ["Inner:1", "Inner:-"]],
    ["class fields and computed keys", `(x) => class { a = x; [x] = 1; static b = x; x() {} }`, ["x:0", "x:0", "x:0"]],
    ["import.meta and new.target are no names", `(meta, target) => function () { import.meta.env; new.target }`, []],
    ["properties, labels and types are no reads", `(a) => { l: for (;;) { break l } return ({ x: a.y, a } as T satisfies U)! }`, ["a:0", "a:0"]],
    ["what a class implements is a type", `() => { class A extends B implements I {} }`, ["B:-"]],
  ])("%s", (_, code, expected) => expect(reads(`const _ = ${code}`)).toEqual(expected));
});

test("moduleNames: imports, declarations, and what is only declared", () => {
  const names = moduleNames(
    parse(`import a, { b as c } from "x"; import * as d from "y"; import type { T } from "z";
      const { e, f: [g] } = {}; export function h() {} export default class i {}
      enum j {} namespace k { const inner = 1 } declare const l: string; declare function m(): void;
      declare global { var n: string }
      if (e) { var o = 1; const block = 2 }
      function scoped() { var local }`),
  );
  expect([..."acdeghijklmno"].filter((n) => !names.has(n))).toEqual([]);
  expect(["b", "f", "inner", "block", "local"].filter((n) => names.has(n))).toEqual([]);
});
