// The one validation walk (ADR 0004): flattens the tree, checks placement and Discord's Limits,
// collects Uploads, and emits component JSON. Every error names the rule and the tags involved.
import type { APIMessageTopLevelComponent, APIModalInteractionResponseCallbackData } from "discord-api-types/v10";
import { type AllowedMentions, type Emoji, isUpload, type Upload } from "../components.ts";
import { MessageFlags } from "../discord.ts";
import { prefixOf, withRoute } from "../codec.ts";
import { localRef, uncompiledHandler } from "../handlers.ts";
import { RenderError } from "../errors.ts";
import type { Choices } from "../options.ts";
import { INPUTS, SELECTS } from "../placement.ts";
import { type Child, type ElementNode, isNode } from "./node.ts";

/** Discord's limits, checked before it sees a message. */
export const LIMITS = {
  components: 40,
  textLength: 4000,
  rowButtons: 5,
  selectOptions: 25,
  groupOptions: 10,
  customId: 100,
  buttonLabel: 80,
  url: 512,
  optionText: 100,
  placeholder: 150,
  sectionTexts: 3,
  galleryItems: 10,
  mediaDescription: 1024,
  files: 10,
  modalTitle: 45,
  modalComponents: 5,
  labelText: 45,
  labelDescription: 100,
  inputPlaceholder: 100,
  inputLength: 4000,
  /** Fewest options of a `<RadioGroup>`. */
  radioOptions: 2,
  fileTypes: 10,
  fileType: 16,
  componentId: 2 ** 31 - 1,
  accentColor: 0xffffff,
  mediaUrl: 2048,
  emojiName: 32,
  /** Users, and roles, listed in `allowedMentions`. */
  mentions: 100,
  /** A Command's names, descriptions and Choice values together. */
  commandLength: 8000,
  /** Slash Commands, and context menu Commands of each kind, per Scope. */
  commands: 100,
  menuCommands: 15,
} as const;

export interface MessageData {
  flags: number;
  components: APIMessageTopLevelComponent[];
  allowed_mentions?: Record<string, unknown>;
}

export type ModalData = APIModalInteractionResponseCallbackData;

export interface RenderedMessage {
  kind: "message";
  data: MessageData;
  /** Files to send with the message, in attachment order. */
  files: Upload[];
}

export interface RenderedModal {
  kind: "modal";
  data: ModalData;
}

export type Rendered = RenderedMessage | RenderedModal;

type Json = Record<string, unknown>;
type Flat = ElementNode | string;

const UPLOAD_NAME = /^[\w.-]+$/;
const SNOWFLAKE = /^\d+$/;
const FILE_TYPE = /^(?:image|video|audio|\..+)$/i;

const tag = (name: string) => `<${name}>`;

/** A `custom_id` for an error message: its routing prefix only, since errors are logged and the rest is Custom ID State. */
const idOf = (customId: string) => {
  const [prefix, rest] = prefixOf(customId);
  return `"${prefix}${rest === undefined ? "" : ":…"}"`;
};

/** Where a Form (forms.ts) keeps its renderer: looked up, not imported, so bots without Forms do not bundle them. */
const FORM = Symbol.for("composurejs.form");

class Walk {
  components = 0;
  textLength = 0;
  readonly customIds = new Map<string, string>();
  readonly ids = new Set<number>();
  readonly files = new Map<string, Upload>();
  /** Rendering a Form's Labels, whose input names carry how they decode. */
  inForm = false;
  constructor(
    readonly modal: boolean,
    /** The Owning Route handlers rendered here are marked with. */
    readonly route: string | undefined,
  ) {}

  /** Counts a component toward the 40. */
  add<T extends Json>(json: T): T {
    this.components++;
    return json;
  }

  /** A component's own numeric `id`, if it has one. 0 is the same as none. */
  id({ tag: owner, props: { id } }: ElementNode): { id?: number } {
    if (typeof id !== "number") return {};
    checkWhole(owner, "id", id, 0, LIMITS.componentId);
    check(id === 0 || !this.ids.has(id), `${tag(owner)} id ${id} is already used in this ${this.root}; ids are unique, or left out`);
    this.ids.add(id);
    return { id };
  }

  get root(): string {
    return this.modal ? "modal" : "message";
  }

  checkTextLength(): void {
    check(this.textLength <= LIMITS.textLength, `A ${this.root} can hold at most ${LIMITS.textLength} characters of text, this View has ${this.textLength}`);
  }

  customId(value: unknown, owner: string, register = true): string {
    if (typeof value !== "string" || value === "") throw new RenderError(`${tag(owner)} needs a customId`);
    if (value.length > LIMITS.customId) {
      throw new RenderError(
        `${tag(owner)} custom_id is ${value.length} characters; the limit is ${LIMITS.customId}. Carry an id and load the rest instead (custom_id ${idOf(value)})`,
      );
    }
    const first = this.customIds.get(value);
    if (first) {
      throw new RenderError(
        `custom_id ${idOf(value)} is used twice in one ${this.root} (${tag(first)} and ${tag(owner)})${this.modal ? "" : ". In a loop, have each handler read something that differs, such as `item.id`"}`,
      );
    }
    if (register) this.customIds.set(value, owner);
    return value;
  }

  /** A media URL; Uploads are attached and referenced as `attachment://<name>`. */
  media(src: unknown, owner: string): string {
    if (isUpload(src)) {
      if (!UPLOAD_NAME.test(src.name)) throw new RenderError(`Upload name "${src.name}" in ${tag(owner)} may only use letters, digits, "_", "-" and "."`);
      const existing = this.files.get(src.name);
      if (existing && existing !== src) throw new RenderError(`Two different Uploads are named "${src.name}"`);
      checkText(owner, "Upload description", src.description, LIMITS.mediaDescription);
      this.files.set(src.name, src);
      return `attachment://${src.name}`;
    }
    if (typeof src !== "string" || src === "") throw new RenderError(`${tag(owner)} needs a src`);
    checkText(owner, "src", src, LIMITS.mediaUrl);
    check(src.startsWith("attachment://") || URL.canParse(src), `${tag(owner)} src "${src.slice(0, 40)}" is not a full URL, such as "https://example.com/cat.png"`);
    return src;
  }
}

export interface RenderOptions {
  /** The Owning Route (ADR 0026): its key is added to the `custom_id` of every handler rendered. */
  route?: string | undefined;
}

/** Renders a View: a Components V2 message, or a modal when its root is `<Modal>`. */
export async function render(view: Child, options: RenderOptions = {}): Promise<Rendered> {
  const roots = await flatten(view);
  const only = roots.length === 1 ? roots[0] : undefined;
  if (typeof only === "object" && only.tag === "Modal") {
    return { kind: "modal", data: await renderModal(only, options.route) };
  }

  const walk = new Walk(false, options.route);
  const message = typeof only === "object" && only.tag === "Message" ? only : undefined;
  const children = message ? await childrenOf(message) : roots;
  const components = (await renderBlocks(children, undefined, walk)) as unknown as APIMessageTopLevelComponent[];
  if (components.length === 0) throw new RenderError("The View renders no components");
  if (walk.components > LIMITS.components) throw new RenderError(`A message can hold at most ${LIMITS.components} components, this View has ${walk.components}`);
  walk.checkTextLength();
  if (walk.files.size > LIMITS.files) throw new RenderError(`A message can carry at most ${LIMITS.files} files, this View has ${walk.files.size}`);

  const props = (message?.props ?? {}) as { ephemeral?: boolean; suppressNotifications?: boolean; allowedMentions?: AllowedMentions };
  let flags: number = MessageFlags.IsComponentsV2;
  if (props.ephemeral) flags |= MessageFlags.Ephemeral;
  if (props.suppressNotifications) flags |= MessageFlags.SuppressNotifications;
  const data: MessageData = { flags, components };
  if (props.allowedMentions) data.allowed_mentions = allowedMentions(props.allowedMentions);
  return { kind: "message", data, files: [...walk.files.values()] };
}

/** Renders a View that must be a message. */
export async function renderMessage(view: Child, options: RenderOptions = {}): Promise<RenderedMessage> {
  const rendered = await render(view, options);
  if (rendered.kind !== "message") throw new RenderError("A <Modal> cannot be sent as a message");
  return rendered;
}

async function flatten(child: Child, parent?: string, out: Flat[] = []): Promise<Flat[]> {
  if (child === null || child === undefined || typeof child === "boolean") return out;
  if (typeof child === "string") out.push(child);
  else if (typeof child === "number" || typeof child === "bigint") out.push(String(child));
  else if (child instanceof Promise) await flatten((await (child as Promise<unknown>)) as Child, parent, out);
  else if (isNode(child)) {
    if (child.tag === "Fragment") await flatten(child.props.children as Child, parent, out);
    else out.push(child);
  } else if (typeof child === "object" && Symbol.iterator in child) for (const c of child) await flatten(c, parent, out);
  else {
    // Only its keys: what an object holds stays out of the logs.
    const what = typeof child === "object" ? `an object (${Object.keys(child).slice(0, 5).join(", ") || "no fields"})` : `a ${typeof child}`;
    throw new RenderError(`${parent ? tag(parent) : "A View"} has ${what} as a child; render text or a tag, such as one of its fields`);
  }
  return out;
}

const childrenOf = (node: ElementNode) => flatten(node.props.children as Child, node.tag);

function misplaced(child: Flat, parent: string | undefined): RenderError {
  const what = typeof child === "string" ? "text" : tag(child.tag);
  if (typeof child !== "string" && (child.tag === "Message" || child.tag === "Modal")) {
    return new RenderError(`${what} can only be the root of a View`);
  }
  return new RenderError(`${what} cannot go ${parent ? `inside ${tag(parent)}` : "at the top of a message"}`);
}

function check(ok: boolean, message: string): void {
  if (!ok) throw new RenderError(message);
}

function checkText(owner: string, field: string, value: string | undefined, max: number, min = 0): void {
  if (value === undefined) return;
  check(value.length >= min, `${tag(owner)} ${field} must not be empty`);
  check(value.length <= max, `${tag(owner)} ${field} is ${value.length} characters; the limit is ${max}`);
}

function checkWhole(owner: string, field: string, value: number | undefined, min: number, max: number): void {
  check(value === undefined || (Number.isInteger(value) && value >= min && value <= max), `${tag(owner)} ${field} must be a whole number, ${min}-${max}`);
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** Joins text children (strings and `<br />`), rejecting any other tag. */
async function textOf(node: ElementNode): Promise<string> {
  let out = "";
  for (const child of await childrenOf(node)) {
    if (typeof child === "string") out += child;
    else if (child.tag === "br") out += "\n";
    else throw misplaced(child, node.tag);
  }
  return out;
}

/** Bare text and `<br />` between blocks join into one Text Display. */
async function renderBlocks(children: Flat[], parent: "Container" | undefined, walk: Walk): Promise<Json[]> {
  const out: Json[] = [];
  let text: string | undefined;
  const flush = () => {
    if (text !== undefined && text.trim() !== "") out.push(textDisplay(text, walk));
    text = undefined;
  };
  for (const child of children) {
    if (typeof child === "string" || child.tag === "br") {
      text = (text ?? "") + (typeof child === "string" ? child : "\n");
      continue;
    }
    flush();
    switch (child.tag) {
      case "Text":
        out.push(await renderText(child, walk));
        break;
      case "Container":
        if (parent === "Container") throw misplaced(child, parent);
        out.push(await renderContainer(child, walk));
        break;
      case "Section":
        out.push(await renderSection(child, walk));
        break;
      case "Row":
        out.push(await renderRow(child, walk));
        break;
      case "Gallery":
        out.push(await renderGallery(child, walk));
        break;
      case "Separator":
        out.push(renderSeparator(child, walk));
        break;
      case "File":
        out.push(renderFile(child, walk));
        break;
      default:
        throw misplaced(child, parent);
    }
  }
  flush();
  return out;
}

function textDisplay(content: string, walk: Walk, node?: ElementNode): Json {
  walk.textLength += content.length;
  return walk.add({ type: 10, ...(node && walk.id(node)), content });
}

async function renderText(node: ElementNode, walk: Walk): Promise<Json> {
  const content = typeof node.props.content === "string" ? node.props.content : await textOf(node);
  check(content.trim() !== "", "<Text> is empty; Discord rejects empty text");
  return textDisplay(content, walk, node);
}

async function renderContainer(node: ElementNode, walk: Walk): Promise<Json> {
  const { accentColor, spoiler } = node.props as { accentColor?: number; spoiler?: boolean };
  checkWhole("Container", "accentColor (0xRRGGBB)", accentColor, 0, LIMITS.accentColor);
  const json = walk.add({ type: 17, ...walk.id(node) } as Json);
  json.components = await renderBlocks(await childrenOf(node), "Container", walk);
  check((json.components as Json[]).length > 0, "<Container> is empty");
  if (accentColor !== undefined) json.accent_color = accentColor;
  if (spoiler !== undefined) json.spoiler = spoiler;
  return json;
}

async function renderSection(node: ElementNode, walk: Walk): Promise<Json> {
  const json = walk.add({ type: 9, ...walk.id(node) } as Json);
  const texts: Json[] = [];
  let text: string | undefined;
  const flush = () => {
    if (text !== undefined && text.trim() !== "") texts.push(textDisplay(text, walk));
    text = undefined;
  };
  for (const child of await childrenOf(node)) {
    if (typeof child === "string" || child.tag === "br") {
      text = (text ?? "") + (typeof child === "string" ? child : "\n");
      continue;
    }
    flush();
    if (child.tag === "Text") texts.push(await renderText(child, walk));
    else if (child.tag === "Button" || child.tag === "Thumbnail") {
      throw new RenderError(`${tag(child.tag)} goes in <Section accessory={..}>, not inside <Section>`);
    } else throw misplaced(child, "Section");
  }
  flush();
  check(texts.length >= 1 && texts.length <= LIMITS.sectionTexts, `<Section> needs 1-${LIMITS.sectionTexts} blocks of text, it has ${texts.length}`);
  json.components = texts;

  const accessory = await flatten(node.props.accessory as Child, "Section");
  const [only] = accessory;
  check(accessory.length === 1 && typeof only === "object", "<Section> needs exactly one accessory: a <Button> or <Thumbnail>");
  const acc = only as ElementNode;
  if (acc.tag === "Button") json.accessory = await renderButton(acc, walk);
  else if (acc.tag === "Thumbnail") json.accessory = renderThumbnail(acc, walk);
  else throw new RenderError(`${tag(acc.tag)} cannot be a <Section> accessory; use a <Button> or <Thumbnail>`);
  return json;
}

async function renderRow(node: ElementNode, walk: Walk): Promise<Json> {
  const json = walk.add({ type: 1, ...walk.id(node) } as Json);
  const children = await childrenOf(node);
  const nodes: ElementNode[] = [];
  for (const child of children) {
    if (typeof child === "string") {
      if (child.trim() === "") continue;
      throw misplaced(child, "Row");
    }
    if (child.tag !== "Button" && !SELECTS.includes(child.tag)) throw misplaced(child, "Row");
    nodes.push(child);
  }
  check(nodes.length > 0, "<Row> is empty");
  const selects = nodes.filter((n) => n.tag !== "Button");
  if (selects.length > 0) {
    check(nodes.length === 1, `A <Row> holds up to ${LIMITS.rowButtons} <Button>s or one select, not ${nodes.map((n) => tag(n.tag)).join(" + ")}`);
    json.components = [await renderSelect(selects[0]!, walk)];
  } else {
    check(nodes.length <= LIMITS.rowButtons, `A <Row> holds at most ${LIMITS.rowButtons} <Button>s, this one has ${nodes.length}`);
    // In order: the walk's counts and custom_id checks are shared state.
    const buttons: Json[] = [];
    for (const n of nodes) buttons.push(await renderButton(n, walk));
    json.components = buttons;
  }
  return json;
}

const BUTTON_STYLES = { primary: 1, secondary: 2, success: 3, danger: 4 } as const;

async function renderButton(node: ElementNode, walk: Walk): Promise<Json> {
  const p = node.props as {
    style?: keyof typeof BUTTON_STYLES;
    customId?: string;
    onClick?: unknown;
    url?: string;
    skuId?: string;
    label?: string;
    emoji?: Emoji;
    disabled?: boolean;
  };
  const label = p.label ?? ((await textOf(node)).trim() || undefined);
  const json = walk.add({ type: 2, ...walk.id(node) } as Json);
  if (p.skuId !== undefined) {
    check(
      label === undefined && p.emoji === undefined && p.customId === undefined && !p.onClick && p.url === undefined,
      "A premium <Button> (skuId) has no label, emoji, customId, onClick or url: a click opens the purchase",
    );
    check(SNOWFLAKE.test(p.skuId), "<Button> skuId must be the id of a SKU");
    return Object.assign(json, { style: 6, sku_id: p.skuId }, p.disabled !== undefined && { disabled: p.disabled });
  }
  check(label !== undefined || p.emoji !== undefined, "<Button> needs a label or an emoji");
  checkText("Button", "label", label, LIMITS.buttonLabel);
  if (p.url !== undefined) {
    check(p.customId === undefined && !p.onClick, "A link <Button> (url) cannot have a customId or onClick: a click only opens the URL");
    check(p.style === undefined, "A link <Button> (url) takes no style");
    checkText("Button", "url", p.url, LIMITS.url, 1);
    check(URL.canParse(p.url), `<Button> url "${p.url.slice(0, 40)}" is not a full URL, such as "https://example.com"`);
    Object.assign(json, { style: 5, url: p.url });
  } else {
    Object.assign(json, { style: BUTTON_STYLES[p.style ?? "secondary"], custom_id: walk.customId(handlerId(node, "onClick", walk), "Button") });
  }
  if (label !== undefined) json.label = label;
  if (p.emoji !== undefined) json.emoji = emoji("Button", p.emoji);
  if (p.disabled !== undefined) json.disabled = p.disabled;
  return json;
}

function emoji(owner: string, value: Emoji): Json {
  const custom = typeof value === "string" && /^<(a?):([\w~]+):(\d+)>$/.exec(value);
  const json = custom ? { id: custom[3], name: custom[2], ...(custom[1] && { animated: true }) } : typeof value === "string" ? { name: value } : { ...value };
  // An id alone is enough: Discord finds the emoji by it.
  check(
    Boolean(json.id ? SNOWFLAKE.test(json.id) : json.name) && (json.name ?? "").length <= LIMITS.emojiName,
    `${tag(owner)} emoji must be an emoji ("👍"), "<:name:id>" or { id, name }`,
  );
  return json;
}

const SELECT_TYPES: Record<string, number> = { StringSelect: 3, UserSelect: 5, RoleSelect: 6, MentionableSelect: 7, ChannelSelect: 8 };
const DEFAULT_TYPE: Record<string, string> = { UserSelect: "user", RoleSelect: "role", ChannelSelect: "channel" };

async function renderSelect(node: ElementNode, walk: Walk): Promise<Json> {
  const p = node.props as {
    customId?: string;
    placeholder?: string;
    minValues?: number;
    maxValues?: number;
    disabled?: boolean;
    required?: boolean;
    defaultValues?: (string | { id: string; type: string })[];
    channelTypes?: number[];
  };
  const json = walk.add({
    type: SELECT_TYPES[node.tag],
    ...walk.id(node),
    custom_id: walk.customId(walk.modal ? inputName(node, walk) : handlerId(node, "onSelect", walk), node.tag),
  } as Json);
  if (!walk.modal) check(node.props.name === undefined, `${tag(node.tag)} name only applies in a <Modal>; in a message use onSelect`);
  checkText(node.tag, "placeholder", p.placeholder, LIMITS.placeholder);
  if (p.placeholder !== undefined) json.placeholder = p.placeholder;
  if (walk.modal) check(p.disabled === undefined, `${tag(node.tag)} disabled only applies in messages`);
  else check(p.required === undefined, `${tag(node.tag)} required only applies in modals`);
  if (p.disabled !== undefined) json.disabled = p.disabled;
  if (p.required !== undefined) json.required = p.required;

  let count: number = LIMITS.selectOptions;
  let defaults: { id: string; type?: string }[] = [];
  if (node.tag === "StringSelect") {
    const options = await renderOptions(node, 1, LIMITS.selectOptions, true);
    json.options = options;
    count = options.length;
  } else {
    if (p.defaultValues) {
      defaults = p.defaultValues.map((v) => (typeof v === "string" ? { id: v, type: DEFAULT_TYPE[node.tag]! } : v));
      check(
        defaults.every((v) => SNOWFLAKE.test(v.id)),
        `${tag(node.tag)} defaultValues must be ids`,
      );
      json.default_values = defaults;
    }
    if (p.channelTypes) json.channel_types = unique(p.channelTypes);
  }
  minMax(node, json, walk, count, 1);
  const { min_values: min = 1, max_values: max = 1 } = json as { min_values?: number; max_values?: number };
  check(
    defaults.length === 0 || (defaults.length >= min && defaults.length <= max),
    `${tag(node.tag)} has ${defaults.length} defaultValues, but takes ${min}-${max}: see minValues and maxValues (1 unless set)`,
  );
  return json;
}

/** `min_values` and `max_values`, each at most `ceiling`; `most` is Discord's maximum when `maxValues` is left out. */
function minMax(node: ElementNode, json: Json, walk: Walk, ceiling: number, most: number): void {
  const { minValues: min, maxValues: max } = node.props as { minValues?: number; maxValues?: number };
  checkWhole(node.tag, "minValues", min, 0, ceiling);
  checkWhole(node.tag, "maxValues", max, 1, ceiling);
  if (max !== undefined) json.max_values = max;
  if (min === undefined) return;
  json.min_values = min;
  check(min <= (max ?? most), `${tag(node.tag)} minValues is greater than maxValues${max === undefined ? `, which is ${most} unless set` : ""}`);
  // A modal input is required unless it says otherwise, and Discord rejects a required one that takes nothing.
  if (walk.modal && min === 0) {
    check(json.required !== true, `${tag(node.tag)} is required, so minValues cannot be 0`);
    json.required = false;
  }
}

/** `options={choices}` first, then `<Option>` children. */
async function renderOptions(node: ElementNode, min: number, max: number, withEmoji: boolean): Promise<Json[]> {
  const out: Json[] = ((node.props.options as Choices<string> | undefined) ?? []).map(({ name, value }) => ({ label: name, value }));
  for (const child of await childrenOf(node)) {
    if (typeof child === "string") {
      if (child.trim() === "") continue;
      throw misplaced(child, node.tag);
    }
    if (child.tag !== "Option") throw misplaced(child, node.tag);
    const p = child.props as { value?: string; label?: string; description?: string; emoji?: Emoji; default?: boolean };
    const option: Json = { label: p.label ?? (await textOf(child)).trim(), value: p.value };
    if (p.description !== undefined) option.description = p.description;
    if (p.emoji !== undefined) {
      check(withEmoji, `<Option> emoji only applies in selects, not in ${tag(node.tag)}`);
      option.emoji = emoji("Option", p.emoji);
    }
    if (p.default !== undefined) option.default = p.default;
    out.push(option);
  }
  check(out.length >= min && out.length <= max, `${tag(node.tag)} needs ${min}-${max} options, it has ${out.length}`);
  const values = new Set<unknown>();
  for (const o of out) {
    check(typeof o.value === "string", `<Option> in ${tag(node.tag)} needs a value`);
    checkText("Option", "value", o.value as string, LIMITS.optionText, 1);
    checkText("Option", "label", o.label as string, LIMITS.optionText, 1);
    checkText("Option", "description", o.description as string | undefined, LIMITS.optionText);
    check(!values.has(o.value), `${tag(node.tag)} has two options with value "${String(o.value)}"`);
    values.add(o.value);
  }
  return out;
}

function renderThumbnail(node: ElementNode, walk: Walk): Json {
  const p = node.props as { src?: unknown; description?: string; spoiler?: boolean };
  checkText("Thumbnail", "description", p.description, LIMITS.mediaDescription, 1);
  return walk.add({
    type: 11,
    ...walk.id(node),
    media: { url: walk.media(p.src, "Thumbnail") },
    ...(p.description !== undefined && { description: p.description }),
    ...(p.spoiler !== undefined && { spoiler: p.spoiler }),
  });
}

async function renderGallery(node: ElementNode, walk: Walk): Promise<Json> {
  const items: Json[] = [];
  for (const child of await childrenOf(node)) {
    if (typeof child === "string" && child.trim() === "") continue;
    if (typeof child === "string" || child.tag !== "Item") throw misplaced(child, "Gallery");
    const p = child.props as { src?: unknown; description?: string; spoiler?: boolean };
    checkText("Item", "description", p.description, LIMITS.mediaDescription, 1);
    items.push({
      media: { url: walk.media(p.src, "Item") },
      ...(p.description !== undefined && { description: p.description }),
      ...(p.spoiler !== undefined && { spoiler: p.spoiler }),
    });
  }
  check(items.length >= 1 && items.length <= LIMITS.galleryItems, `<Gallery> needs 1-${LIMITS.galleryItems} <Item>s, it has ${items.length}`);
  return walk.add({ type: 12, ...walk.id(node), items });
}

function renderSeparator(node: ElementNode, walk: Walk): Json {
  const { divider, spacing } = node.props as { divider?: boolean; spacing?: "small" | "large" };
  return walk.add({
    type: 14,
    ...walk.id(node),
    ...(divider !== undefined && { divider }),
    ...(spacing !== undefined && { spacing: spacing === "large" ? 2 : 1 }),
  });
}

function renderFile(node: ElementNode, walk: Walk): Json {
  const { src, spoiler } = node.props as { src?: unknown; spoiler?: boolean };
  check(isUpload(src) || (typeof src === "string" && src.startsWith("attachment://")), "<File> src must be an Upload or attachment://<name>");
  return walk.add({ type: 13, ...walk.id(node), file: { url: walk.media(src, "File") }, ...(spoiler !== undefined && { spoiler }) });
}

function allowedMentions(a: AllowedMentions): Json {
  const json: Json = { parse: a.parse ?? [] };
  for (const kind of ["users", "roles"] as const) {
    if (!a[kind]) continue;
    const ids = (json[kind] = unique(a[kind]));
    check(ids.length <= LIMITS.mentions && ids.every((id) => SNOWFLAKE.test(id)), `<Message> allowedMentions ${kind} must be at most ${LIMITS.mentions} ids`);
    check(ids.length === 0 || !a.parse?.includes(kind), `<Message> allowedMentions takes ${kind} or parse: ["${kind}"], not both`);
  }
  if (a.repliedUser !== undefined) json.replied_user = a.repliedUser;
  return json;
}

// ---- Modals --------------------------------------------------------------------------------

async function renderModal(node: ElementNode, route: string | undefined): Promise<ModalData> {
  const walk = new Walk(true, route);
  const p = node.props as { title?: string; customId?: string; form?: unknown; values?: unknown };
  check(typeof p.title === "string", "<Modal> needs a title");
  const form = (p.form as Record<symbol, unknown> | undefined)?.[FORM] as ((values: Record<string, unknown>) => ElementNode[]) | undefined;
  check(p.form === undefined || typeof form === "function", "<Modal> form must be made with form({ .. })");
  check(p.values === undefined || p.form !== undefined, "<Modal> values prefill a form; there is no form");
  checkText("Modal", "title", p.title, LIMITS.modalTitle, 1);
  const customId = walk.customId(handlerId(node, "onSubmit", walk), "Modal", false);

  const components: Json[] = [];
  let text: string | undefined;
  const flush = () => {
    if (text !== undefined && text.trim() !== "") components.push(textDisplay(text, walk));
    text = undefined;
  };
  for (const child of await childrenOf(node)) {
    if (typeof child === "string" || child.tag === "br") {
      text = (text ?? "") + (typeof child === "string" ? child : "\n");
      continue;
    }
    flush();
    if (child.tag === "Text") components.push(await renderText(child, walk));
    else if (child.tag === "Label" && form) throw new RenderError("<Label> cannot go next to <Modal form={..}>: add it to the Form as a Field");
    else if (child.tag === "Label") components.push(await renderLabel(child, walk));
    else if (INPUTS.includes(child.tag)) throw new RenderError(`${tag(child.tag)} goes inside a <Label> in a <Modal>`);
    else throw misplaced(child, "Modal");
  }
  flush();
  if (form) {
    walk.inForm = true;
    for (const label of form((p.values ?? {}) as Record<string, unknown>)) components.push(await renderLabel(label, walk));
  }
  check(components.length >= 1 && components.length <= LIMITS.modalComponents, `A <Modal> holds 1-${LIMITS.modalComponents} <Label>s and <Text>s, it has ${components.length}`);
  walk.checkTextLength();
  return { custom_id: customId, title: p.title!, components } as unknown as ModalData;
}

async function renderLabel(node: ElementNode, walk: Walk): Promise<Json> {
  const p = node.props as { text?: string; description?: string };
  check(typeof p.text === "string", "<Label> needs text");
  checkText("Label", "text", p.text, LIMITS.labelText, 1);
  checkText("Label", "description", p.description, LIMITS.labelDescription, 1);
  const inputs: ElementNode[] = [];
  for (const child of await childrenOf(node)) {
    if (typeof child === "string") {
      if (child.trim() === "") continue;
      throw new RenderError("text cannot go inside <Label>; use its text and description props");
    }
    if (!INPUTS.includes(child.tag)) throw misplaced(child, "Label");
    inputs.push(child);
  }
  check(inputs.length === 1, `<Label> holds exactly one input, "${p.text}" has ${inputs.length}`);
  return walk.add({
    type: 18,
    ...walk.id(node),
    label: p.text,
    ...(p.description !== undefined && { description: p.description }),
    component: await renderInput(inputs[0]!, walk),
  });
}

async function renderInput(node: ElementNode, walk: Walk): Promise<Json> {
  if (SELECTS.includes(node.tag)) return renderSelect(node, walk);
  const p = node.props as Record<string, unknown> & { required?: boolean };
  const json = walk.add({ ...walk.id(node), custom_id: walk.customId(inputName(node, walk), node.tag) } as Json);
  if (p.required !== undefined) json.required = p.required;
  switch (node.tag) {
    case "TextInput": {
      const { paragraph, minLength, maxLength, placeholder, value } = p as { paragraph?: boolean; minLength?: number; maxLength?: number; placeholder?: string; value?: string };
      Object.assign(json, { type: 4, style: paragraph ? 2 : 1 });
      checkWhole("TextInput", "minLength", minLength, 0, LIMITS.inputLength);
      checkWhole("TextInput", "maxLength", maxLength, 1, LIMITS.inputLength);
      if (minLength !== undefined) json.min_length = minLength;
      if (maxLength !== undefined) json.max_length = maxLength;
      if (minLength !== undefined && maxLength !== undefined) check(minLength <= maxLength, "<TextInput> minLength is greater than maxLength");
      checkText("TextInput", "placeholder", placeholder, LIMITS.inputPlaceholder);
      checkText("TextInput", "value", value, maxLength ?? LIMITS.inputLength);
      if (placeholder !== undefined) json.placeholder = placeholder;
      if (value !== undefined) json.value = value;
      return json;
    }
    case "RadioGroup":
      return Object.assign(json, { type: 21, options: await renderOptions(node, LIMITS.radioOptions, LIMITS.groupOptions, false) });
    case "CheckboxGroup": {
      const options = await renderOptions(node, 1, LIMITS.groupOptions, false);
      Object.assign(json, { type: 22, options });
      minMax(node, json, walk, options.length, options.length);
      return json;
    }
    case "Checkbox":
      check(p.required === undefined, "<Checkbox> is never required");
      return Object.assign(json, { type: 23 }, p.default !== undefined && { default: p.default });
    case "FileUpload": {
      Object.assign(json, { type: 19 });
      minMax(node, json, walk, LIMITS.files, 1);
      if (p.fileTypes !== undefined) {
        const types = unique(p.fileTypes as string[]);
        check(
          types.length <= LIMITS.fileTypes && types.every((t) => FILE_TYPE.test(t) && t.length <= LIMITS.fileType),
          `<FileUpload> fileTypes must be at most ${LIMITS.fileTypes} of "image", "video", "audio" and extensions such as ".pdf"`,
        );
        json.file_types = types;
      }
      return json;
    }
  }
  throw misplaced(node, "Label");
}

/** `customId`, or the handler prop that stands for it (`onClick`, `onSelect`, `onSubmit`), marked with the Owning Route. */
function handlerId(node: ElementNode, prop: string, walk: Walk): unknown {
  const { customId } = node.props;
  let handler = node.props[prop];
  if (typeof handler === "function") {
    handler = localRef(handler);
    if (handler === undefined) throw uncompiledHandler(`<${node.tag} ${prop}>`);
  }
  if (customId !== undefined && handler !== undefined) throw new RenderError(`${tag(node.tag)} takes customId or ${prop}, not both`);
  if (typeof handler === "string") return withRoute(handler, walk.route);
  check(customId !== undefined, `${tag(node.tag)} has no action: give it ${prop}${node.tag === "Button" ? ", url, skuId" : ""} or customId`);
  return customId;
}

/** A modal input's `name`: its `custom_id`, and its key in the submit handler's values. */
function inputName(node: ElementNode, walk: Walk): string {
  const { name } = node.props;
  check(typeof name === "string" && name !== "", `${tag(node.tag)} in a <Modal> needs a name, its key in onSubmit's values`);
  // "~" marks how a Form Field decodes (ADR 0028).
  check(walk.inForm || !(name as string).includes("~"), `${tag(node.tag)} name "${name as string}" cannot contain "~"`);
  return name as string;
}
