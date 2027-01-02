// The placement rules (ADR 0023): which built-in tags may go directly inside which. Only the build
// and the lint rule use this table (check.ts). Rendering enforces the same rules itself, so that
// bots do not bundle the table: change one here and in jsx/render.ts together.
// test/placement.test.tsx renders every pair against the table, so the two cannot drift.
import { ACCESSORY, INPUTS, SELECTS } from "../tags.ts";

export { ACCESSORY, INPUTS, SELECTS };

/** Every built-in tag: the PascalCase exports of `composurejs`. */
export const TAGS: readonly string[] = [
  "Message",
  "Container",
  "Section",
  "Text",
  "Separator",
  "Row",
  "Thumbnail",
  "Gallery",
  "Item",
  "File",
  "Button",
  "Option",
  "Modal",
  "Label",
  ...INPUTS,
];

/** A text child (a string that is not only whitespace), or `<br />`. */
export const TEXT = "#text";

export interface Placement {
  /** What may go directly inside: tags, and {@link TEXT}. */
  children: readonly string[];
  /** The reason a child cannot go inside, where it says more than "cannot go inside". */
  hints?: Readonly<Record<string, string>>;
}

const BLOCKS = [TEXT, "Text", "Section", "Row", "Gallery", "Separator", "File"];
const ACCESSORY_HINT = "goes in <Section accessory={..}>, not inside <Section>";

/** Placement by parent tag. A tag missing here takes no children the walk looks at. */
export const PLACEMENT: Readonly<Record<string, Placement>> = {
  Message: { children: [...BLOCKS, "Container"] },
  Container: { children: BLOCKS },
  Section: { children: [TEXT, "Text"], hints: { Button: ACCESSORY_HINT, Thumbnail: ACCESSORY_HINT } },
  Text: { children: [TEXT] },
  Button: { children: [TEXT] },
  Option: { children: [TEXT] },
  Row: { children: ["Button", ...SELECTS] },
  StringSelect: { children: ["Option"] },
  RadioGroup: { children: ["Option"] },
  CheckboxGroup: { children: ["Option"] },
  Gallery: { children: ["Item"] },
  Modal: { children: [TEXT, "Text", "Label"], hints: Object.fromEntries(INPUTS.map((t) => [t, "goes inside a <Label> in a <Modal>"])) },
  Label: { children: INPUTS, hints: { [TEXT]: "cannot go inside <Label>; use its text and description props" } },
};

const ROOTS = new Set(["Message", "Modal"]);

/**
 * Why `child` cannot go directly inside `parent`, or undefined when it can (or no rule applies).
 * `child` is a tag, `"br"`, or {@link TEXT}.
 */
export function placementError(parent: string, child: string): string | undefined {
  const rules = PLACEMENT[parent];
  if (!rules || rules.children.includes(child === "br" ? TEXT : child)) return undefined;
  const what = child === TEXT ? "text" : `<${child}>`;
  if (ROOTS.has(child)) return `${what} can only be the root of a View`;
  const hint = rules.hints?.[child];
  return `${what} ${hint ?? `cannot go ${parent === "Message" ? "at the top of a message" : `inside <${parent}>`}`}`;
}

/** Why `child` cannot be a `<Section>` accessory, or undefined when it can. */
export function accessoryError(child: string): string | undefined {
  if (ACCESSORY.includes(child)) return undefined;
  if (child === TEXT) return "<Section> needs exactly one accessory: a <Button> or <Thumbnail>";
  return `<${child}> cannot be a <Section> accessory; use a <Button> or <Thumbnail>`;
}
