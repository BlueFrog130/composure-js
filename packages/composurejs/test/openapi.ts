// A small JSON Schema validator over Discord's vendored OpenAPI spec: the keywords its request bodies
// use, no more. A field the spec does not list is an error too, since Discord would ignore it.
import { readFileSync } from "node:fs";

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  oneOf?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  maxProperties?: number;
  required?: string[];
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
}

const spec = JSON.parse(readFileSync(new URL("../spec/openapi.json", import.meta.url), "utf8")) as {
  components: { schemas: Record<string, Schema> };
  paths: Record<string, Record<string, { requestBody: { content: Record<string, { schema: Schema }> } }>>;
};

/** The JSON body an operation takes. */
export const requestBody = (path: string, method: string): Schema => spec.paths[path]![method]!.requestBody.content["application/json"]!.schema;

/** Fields Discord's documentation has and the spec lacks. */
const DOCUMENTED: Record<string, string[]> = { ComponentEmojiForRequest: ["animated"] };

const FORMATS: Record<string, (value: unknown) => boolean> = {
  uri: (v) => typeof v === "string" && (v.startsWith("attachment://") || URL.canParse(v)),
  int32: (v) => Math.abs(v as number) < 2 ** 31,
};

const nameOf = (schema: Schema) => schema.$ref?.split("/").pop();
const resolve = (schema: Schema): Schema => {
  const name = nameOf(schema);
  if (name === undefined) return schema;
  if (!spec.components.schemas[name]) throw new Error(`The spec has no schema ${name}`);
  return spec.components.schemas[name];
};

const typeOf = (value: unknown) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

/** What `value` breaks in `schema` (a schema, or the name of one), as `path: rule` lines. */
export function violations(schema: Schema | string, value: unknown, path = "$"): string[] {
  const reference = typeof schema === "string" ? { $ref: `#/components/schemas/${schema}` } : schema;
  const s = resolve(reference);
  const out: string[] = [];
  const fail = (rule: string) => out.push(`${path}: ${rule}`);

  if (s.type !== undefined) {
    const types = [s.type].flat();
    const ok = types.includes(typeOf(value)) || (types.includes("integer") && Number.isInteger(value));
    if (!ok) return [`${path}: is ${typeOf(value)}, not ${types.join(" or ")}`];
  }
  if (value === null) return [];
  if (s.enum && !s.enum.includes(value)) fail(`must be one of ${s.enum.join(", ")}`);
  if (s.const !== undefined && s.const !== value) fail(`must be ${String(s.const)}`);
  for (const all of s.allOf ?? []) out.push(...violations(all, value, path));
  const union = s.oneOf ?? s.anyOf;
  if (union) {
    const tried = union.map((branch) => violations(branch, value, path));
    if (!tried.some((errors) => errors.length === 0)) {
      // A component names its schema with `type`: report what is wrong with that one.
      const at = union.findIndex((branch) => resolve(resolve(branch).properties?.type ?? {}).enum?.includes((value as { type?: unknown }).type));
      const objects = tried.filter((_, i) => resolve(union[i]!).type !== "null");
      out.push(...(at >= 0 ? tried[at]! : objects.length === 1 ? objects[0]! : [`${path}: matches none of the schemas it may be`]));
    }
  }

  if (typeof value === "number") {
    if (s.minimum !== undefined && value < s.minimum) fail(`must be at least ${s.minimum}`);
    if (s.maximum !== undefined && value > s.maximum) fail(`must be at most ${s.maximum}`);
  }
  if (typeof value === "string") {
    // JSON Schema counts code points.
    const { length } = [...value];
    if (s.minLength !== undefined && length < s.minLength) fail(`must be at least ${s.minLength} characters`);
    if (s.maxLength !== undefined && length > s.maxLength) fail(`must be at most ${s.maxLength} characters`);
    if (s.pattern !== undefined && !new RegExp(s.pattern).test(value)) fail(`must match ${s.pattern}`);
  }
  if (s.format !== undefined && FORMATS[s.format]?.(value) === false) fail(`is not a ${s.format}`);
  if (Array.isArray(value)) {
    if (s.minItems !== undefined && value.length < s.minItems) fail(`must have at least ${s.minItems} items`);
    if (s.maxItems !== undefined && value.length > s.maxItems) fail(`must have at most ${s.maxItems} items`);
    if (s.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size < value.length) fail("must not repeat an item");
    if (s.items) value.forEach((item, i) => out.push(...violations(s.items!, item, `${path}[${i}]`)));
  } else if (typeof value === "object") {
    const fields = value as Record<string, unknown>;
    for (const name of s.required ?? []) if (!(name in fields)) fail(`needs ${name}`);
    for (const [name, field] of Object.entries(fields)) {
      const property = s.properties?.[name] ?? (typeof s.additionalProperties === "object" ? s.additionalProperties : undefined);
      if (property) out.push(...violations(property, field, `${path}.${name}`));
      else if (s.properties && !DOCUMENTED[nameOf(reference) ?? ""]?.includes(name)) fail(`has no field ${name}`);
    }
  }
  return out;
}
