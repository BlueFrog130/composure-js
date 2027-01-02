// The one validation walk (ADR 0004): flattens the tree, checks placement and Discord's Limits,
// collects Uploads, and emits component JSON. Every error names the rule and the tags involved.
import type { APIMessageTopLevelComponent, APIModalInteractionResponseCallbackData } from "discord-api-types/v10";
import { type AllowedMentions, type Emoji, isUpload, type Upload } from "../components.ts";
import { MessageFlags } from "../discord.ts";
import { prefixOf, withRoute } from "../codec.ts";
import { localRef, uncompiledHandler } from "../handlers.ts";
import { RenderError } from "../errors.ts";
import type { Choices } from "../options.ts";
import { ACCESSORY, INPUTS, SELECTS } from "../placement.ts";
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
  mediaUrl: 2048,
  /** Users, and roles, listed in `allowedMentions`. */
  mentions: 100,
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
const FILE_TYPE = /^(?:image|video|audio|\..{1,15})$/i;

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
  /** Tags by the custom_ids and ids they took. */
  readonly seen = new Map<string, string>();
  readonly files = new Map<string, Upload>();
  /** Rendering a Form's Labels, whose input names carry how they decode. */
  inForm = false;
  constructor(
    readonly modal: boolean,
    /** The Owning Route handlers rendered here are marked with. */
    readonly route: string | undefined,
  ) {}

  /** Counts a component toward the 40, with its node's own numeric `id`; 0 is the same as none. */
  add(fields: Json, node?: ElementNode): Json {
    this.components++;
    const id = node?.props.id as number | undefined;
    if (node && id !== undefined) {
      checkWhole(node.tag, "id", id, 0, 2 ** 31 - 1);
      if (id) this.once(`id ${id}`, node.tag);
      fields.id = id;
    }
    return json(fields);
  }

  /** Throws when two components of a View share what must be their own. */
  once(what: string, owner: string, name = what, hint = ""): void {
    const first = this.seen.get(what);
    check(!first, `${name} is used twice in one ${this.root} (${tag(first!)} and ${tag(owner)})${hint}`);
    this.seen.set(what, owner);
  }

  get root(): string {
    return this.modal ? "modal" : "message";
  }

  checkTextLength(): void {
    check(this.textLength <= LIMITS.textLength, `A ${this.root} can hold at most ${LIMITS.textLength} characters of text, this View has ${this.textLength}`);
  }

  customId(value: unknown, owner: string, register = true): string {
    check(typeof value === "string" && value !== "", `${tag(owner)} needs a customId`);
    const id = value as string;
    check(
      id.length <= LIMITS.customId,
      `${tag(owner)} custom_id is ${id.length} characters; the limit is ${LIMITS.customId}. Carry an id and load the rest instead (custom_id ${idOf(id)})`,
    );
    if (register) this.once(`custom_id ${id}`, owner, `custom_id ${idOf(id)}`, this.modal ? "" : ". In a loop, each handler must read something that differs, such as `item.id`");
    return id;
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
    checkUrl(owner, "src", src, LIMITS.mediaUrl);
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
    throw new RenderError(`${tag(parent ?? "Message")} cannot hold this ${typeof child} (${Object.keys(child).slice(0, 5).join(", ")}) as a child; render text or a tag`);
  }
  return out;
}

const childrenOf = (node: ElementNode) => flatten(node.props.children as Child, node.tag);

function misplaced(child: Flat, parent: string | undefined): RenderError {
  const what = typeof child === "string" ? "text" : tag(child.tag);
  if (parent === "Label" && typeof child === "string") return new RenderError("text cannot go inside <Label>; use its text and description props");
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

function must(ok: boolean, owner: string, field: string, rule: string): void {
  check(ok, `${tag(owner)} ${field} must be ${rule}`);
}

function checkWhole(owner: string, field: string, value: number | undefined, min: number, max: number): void {
  must(value === undefined || (Number.isInteger(value) && value >= min && value <= max), owner, field, `a whole number, ${min}-${max}`);
}

function checkIds(owner: string, field: string, ids: readonly string[], max: number): void {
  must(ids.length <= max && ids.every((id) => SNOWFLAKE.test(id)), owner, field, `up to ${max} ids`);
}

/** Any scheme: which ones Discord takes is for it to say. */
function checkUrl(owner: string, field: string, url: string, max: number): void {
  checkText(owner, field, url, max, 1);
  must(url.startsWith("attachment://") || URL.canParse(url), owner, field, "a full URL");
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** Drops the fields that are undefined, so props can be passed on as they are. */
function json(fields: Json): Json {
  for (const key in fields) if (fields[key] === undefined) delete fields[key];
  return fields;
}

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

/** Renders children in order; bare text and `<br />` between tags join into one Text Display. */
async function renderChildren(children: readonly Flat[], walk: Walk, one: (node: ElementNode) => Json | Promise<Json>): Promise<Json[]> {
  const out: Json[] = [];
  let text = "";
  for (const child of [...children, undefined]) {
    if (typeof child === "string") text += child;
    else if (child?.tag === "br") text += "\n";
    else {
      if (text.trim() !== "") out.push(textDisplay(text, walk));
      text = "";
      if (child) out.push(await one(child));
    }
  }
  return out;
}

function renderBlocks(children: readonly Flat[], parent: "Container" | undefined, walk: Walk): Promise<Json[]> {
  return renderChildren(children, walk, (child) => {
    switch (child.tag) {
      case "Text":
        return renderText(child, walk);
      case "Container":
        if (parent === "Container") break;
        return renderContainer(child, walk);
      case "Section":
        return renderSection(child, walk);
      case "Row":
        return renderRow(child, walk);
      case "Gallery":
        return renderGallery(child, walk);
      case "Separator":
        return renderSeparator(child, walk);
      case "File":
        return renderFile(child, walk);
    }
    throw misplaced(child, parent);
  });
}

/** The tags inside a tag that takes only `tags`; the blanks JSX leaves between them are dropped. */
async function tagsOf(node: ElementNode, tags: readonly string[]): Promise<ElementNode[]> {
  const out: ElementNode[] = [];
  for (const child of await childrenOf(node)) {
    if (typeof child === "string" ? child.trim() !== "" : !tags.includes(child.tag)) throw misplaced(child, node.tag);
    if (typeof child !== "string") out.push(child);
  }
  return out;
}

function textDisplay(content: string, walk: Walk, node?: ElementNode): Json {
  walk.textLength += content.length;
  return walk.add({ type: 10, content }, node);
}

async function renderText(node: ElementNode, walk: Walk): Promise<Json> {
  const content = typeof node.props.content === "string" ? node.props.content : await textOf(node);
  check(content.trim() !== "", "<Text> is empty; Discord rejects empty text");
  return textDisplay(content, walk, node);
}

async function renderContainer(node: ElementNode, walk: Walk): Promise<Json> {
  const { accentColor, spoiler } = node.props as { accentColor?: number; spoiler?: boolean };
  checkWhole(node.tag, "accentColor", accentColor, 0, 0xffffff);
  const container = walk.add({ type: 17, accent_color: accentColor, spoiler }, node);
  const components = (container.components = await renderBlocks(await childrenOf(node), "Container", walk));
  check(components.length > 0, "<Container> is empty");
  return container;
}

async function renderSection(node: ElementNode, walk: Walk): Promise<Json> {
  const section = walk.add({ type: 9 }, node);
  const components = (section.components = await renderChildren(await childrenOf(node), walk, (child) => {
    if (child.tag === "Text") return renderText(child, walk);
    if (ACCESSORY.includes(child.tag)) throw new RenderError(`${tag(child.tag)} goes in <Section accessory={..}>, not inside <Section>`);
    throw misplaced(child, node.tag);
  }));
  check(components.length >= 1 && components.length <= LIMITS.sectionTexts, `<Section> needs 1-${LIMITS.sectionTexts} blocks of text, it has ${components.length}`);

  const accessory = await flatten(node.props.accessory as Child, node.tag);
  const [only] = accessory;
  check(accessory.length === 1 && typeof only === "object", "<Section> needs exactly one accessory: a <Button> or <Thumbnail>");
  const acc = only as ElementNode;
  check(ACCESSORY.includes(acc.tag), `${tag(acc.tag)} cannot be a <Section> accessory; use a <Button> or <Thumbnail>`);
  section.accessory = await (acc.tag === "Button" ? renderButton : renderThumbnail)(acc, walk);
  return section;
}

async function renderRow(node: ElementNode, walk: Walk): Promise<Json> {
  const row = walk.add({ type: 1 }, node);
  const nodes = await tagsOf(node, ["Button", ...SELECTS]);
  check(nodes.length > 0, "<Row> is empty");
  const select = nodes.find((n) => n.tag !== "Button");
  if (select) {
    check(nodes.length === 1, `A <Row> holds up to ${LIMITS.rowButtons} <Button>s or one select, not ${nodes.map((n) => tag(n.tag)).join(" + ")}`);
    row.components = [await renderSelect(select, walk)];
  } else {
    check(nodes.length <= LIMITS.rowButtons, `A <Row> holds at most ${LIMITS.rowButtons} <Button>s, this one has ${nodes.length}`);
    // In order: the walk's counts and custom_id checks are shared state.
    const buttons: Json[] = (row.components = []);
    for (const n of nodes) buttons.push(await renderButton(n, walk));
  }
  return row;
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
  const button = walk.add({ type: 2, disabled: p.disabled }, node);
  const acts = p.customId !== undefined || Boolean(p.onClick);
  if (p.skuId !== undefined) {
    check(label === undefined && p.emoji === undefined && !acts && p.url === undefined, "A premium <Button> (skuId) has no label, emoji, customId, onClick or url");
    must(SNOWFLAKE.test(p.skuId), node.tag, "skuId", "an id");
    return Object.assign(button, { style: 6, sku_id: p.skuId });
  }
  check(label !== undefined || p.emoji !== undefined, "<Button> needs a label or an emoji");
  checkText(node.tag, "label", label, LIMITS.buttonLabel);
  if (p.url !== undefined) {
    check(!acts, "A link <Button> (url) cannot have a customId or onClick");
    check(p.style === undefined, "A link <Button> (url) takes no style");
    checkUrl(node.tag, "url", p.url, LIMITS.url);
    Object.assign(button, { style: 5, url: p.url });
  } else {
    Object.assign(button, { style: BUTTON_STYLES[p.style ?? "secondary"], custom_id: walk.customId(handlerId(node, "onClick", walk), node.tag) });
  }
  return Object.assign(button, json({ label, emoji: emoji(node.tag, p.emoji) }));
}

function emoji(owner: string, value: Emoji | undefined): Json | undefined {
  if (value === undefined) return undefined;
  const custom = typeof value === "string" && /^<(a?):([\w~]+):(\d+)>$/.exec(value);
  const parts = custom ? { id: custom[3], name: custom[2], ...(custom[1] && { animated: true }) } : typeof value === "string" ? { name: value } : { ...value };
  const { id, name = "" } = parts;
  // An id alone is enough: Discord finds the emoji by it.
  must(Boolean(id ? SNOWFLAKE.test(id) : name) && name.length <= 32, owner, "emoji", '"👍", "<:name:id>" or { id, name }');
  return parts;
}

const SELECT_TYPES: Record<string, number> = { StringSelect: 3, UserSelect: 5, RoleSelect: 6, MentionableSelect: 7, ChannelSelect: 8 };
const DEFAULT_TYPE: Record<string, string> = { UserSelect: "user", RoleSelect: "role", ChannelSelect: "channel" };

async function renderSelect(node: ElementNode, walk: Walk): Promise<Json> {
  const { tag: owner, props } = node;
  const p = props as {
    placeholder?: string;
    disabled?: boolean;
    required?: boolean;
    defaultValues?: (string | { id: string; type: string })[];
    channelTypes?: number[];
  };
  const select = walk.add(
    {
      type: SELECT_TYPES[owner],
      custom_id: walk.customId(walk.modal ? inputName(node, walk) : handlerId(node, "onSelect", walk), owner),
      placeholder: p.placeholder,
      disabled: p.disabled,
      required: p.required,
    },
    node,
  );
  if (!walk.modal) check(props.name === undefined, `${tag(owner)} name only applies in a <Modal>; in a message use onSelect`);
  checkText(owner, "placeholder", p.placeholder, LIMITS.placeholder);
  if (walk.modal) check(p.disabled === undefined, `${tag(owner)} disabled only applies in messages`);
  else check(p.required === undefined, `${tag(owner)} required only applies in modals`);

  if (owner === "StringSelect") {
    const options = (select.options = await renderOptions(node, 1, LIMITS.selectOptions));
    minMax(node, select, walk, options.length, 1);
    return select;
  }
  const defaults = p.defaultValues?.map((v) => (typeof v === "string" ? { id: v, type: DEFAULT_TYPE[owner] } : v));
  const [min, max] = minMax(node, select, walk, LIMITS.selectOptions, 1);
  if (defaults?.length) {
    checkIds(
      owner,
      "defaultValues",
      defaults.map((v) => v.id),
      max,
    );
    check(defaults.length >= min, `${tag(owner)} has fewer defaultValues than minValues`);
  }
  return Object.assign(select, json({ default_values: defaults, channel_types: p.channelTypes && unique(p.channelTypes) }));
}

/** Adds `min_values` and `max_values`, each at most `ceiling`, and returns what they come to; `most` is Discord's maximum when `maxValues` is left out. */
function minMax({ tag: owner, props }: ElementNode, input: Json, walk: Walk, ceiling: number, most: number): [min: number, max: number] {
  const { minValues: min, maxValues: max } = props as { minValues?: number; maxValues?: number };
  checkWhole(owner, "minValues", min, 0, ceiling);
  checkWhole(owner, "maxValues", max, 1, ceiling);
  check((min ?? 1) <= (max ?? most), `${tag(owner)} minValues is greater than maxValues (${max ?? most})`);
  // A modal input is required unless it says otherwise, and Discord rejects a required one that takes nothing.
  if (walk.modal && min === 0) {
    check(!input.required, `${tag(owner)} is required, so minValues cannot be 0`);
    input.required = false;
  }
  Object.assign(input, json({ min_values: min, max_values: max }));
  return [min ?? 1, max ?? most];
}

/** `options={choices}` first, then `<Option>` children. */
async function renderOptions(node: ElementNode, min: number, max: number): Promise<Json[]> {
  const out: Json[] = ((node.props.options as Choices<string> | undefined) ?? []).map(({ name, value }) => ({ label: name, value }));
  for (const child of await tagsOf(node, ["Option"])) {
    const p = child.props as { value?: string; label?: string; description?: string; emoji?: Emoji; default?: boolean };
    check(p.emoji === undefined || SELECTS.includes(node.tag), `<Option> emoji only applies in selects, not in ${tag(node.tag)}`);
    out.push(json({ label: p.label ?? (await textOf(child)).trim(), value: p.value, description: p.description, emoji: emoji(child.tag, p.emoji), default: p.default }));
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

/** What `<Thumbnail>` and `<Item>` share. */
function mediaOf(node: ElementNode, walk: Walk): Json {
  const p = node.props as { src?: unknown; description?: string; spoiler?: boolean };
  checkText(node.tag, "description", p.description, LIMITS.mediaDescription, 1);
  return json({ media: { url: walk.media(p.src, node.tag) }, description: p.description, spoiler: p.spoiler });
}

const renderThumbnail = (node: ElementNode, walk: Walk): Json => walk.add({ type: 11, ...mediaOf(node, walk) }, node);

async function renderGallery(node: ElementNode, walk: Walk): Promise<Json> {
  const items = (await tagsOf(node, ["Item"])).map((item) => mediaOf(item, walk));
  check(items.length >= 1 && items.length <= LIMITS.galleryItems, `<Gallery> needs 1-${LIMITS.galleryItems} <Item>s, it has ${items.length}`);
  return walk.add({ type: 12, items }, node);
}

function renderSeparator(node: ElementNode, walk: Walk): Json {
  const { divider, spacing } = node.props as { divider?: boolean; spacing?: "small" | "large" };
  return walk.add({ type: 14, divider, spacing: spacing && (spacing === "large" ? 2 : 1) }, node);
}

function renderFile(node: ElementNode, walk: Walk): Json {
  const { src, spoiler } = node.props as { src?: unknown; spoiler?: boolean };
  check(isUpload(src) || (typeof src === "string" && src.startsWith("attachment://")), "<File> src must be an Upload or attachment://<name>");
  return walk.add({ type: 13, file: { url: walk.media(src, node.tag) }, spoiler }, node);
}

function allowedMentions(a: AllowedMentions): Json {
  const out = json({ parse: a.parse ?? [], users: a.users && unique(a.users), roles: a.roles && unique(a.roles), replied_user: a.repliedUser });
  for (const kind of ["users", "roles"] as const) {
    if (!a[kind]?.length) continue;
    checkIds("Message", `allowedMentions ${kind}`, out[kind] as string[], LIMITS.mentions);
    check(!a.parse?.includes(kind), `<Message> allowedMentions takes ${kind} or parse: ["${kind}"], not both`);
  }
  return out;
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

  const components = await renderChildren(await childrenOf(node), walk, (child) => {
    if (child.tag === "Text") return renderText(child, walk);
    check(child.tag !== "Label" || !form, "<Label> cannot go next to <Modal form={..}>: add it to the Form as a Field");
    if (child.tag === "Label") return renderLabel(child, walk);
    if (INPUTS.includes(child.tag)) throw new RenderError(`${tag(child.tag)} goes inside a <Label> in a <Modal>`);
    throw misplaced(child, node.tag);
  });
  if (form) {
    walk.inForm = true;
    for (const label of form((p.values ?? {}) as Record<string, unknown>)) components.push(await renderLabel(label, walk));
  }
  check(components.length >= 1 && components.length <= LIMITS.modalComponents, `A <Modal> holds 1-${LIMITS.modalComponents} <Label>s and <Text>s, it has ${components.length}`);
  walk.checkTextLength();
  return { custom_id: customId, title: p.title!, components } as unknown as ModalData;
}

async function renderLabel(node: ElementNode, walk: Walk): Promise<Json> {
  const { text, description } = node.props as { text?: string; description?: string };
  check(typeof text === "string", "<Label> needs text");
  checkText(node.tag, "text", text, LIMITS.labelText, 1);
  checkText(node.tag, "description", description, LIMITS.labelDescription, 1);
  const inputs = await tagsOf(node, INPUTS);
  check(inputs.length === 1, `<Label> holds exactly one input, "${text}" has ${inputs.length}`);
  return walk.add({ type: 18, label: text, description, component: await renderInput(inputs[0]!, walk) }, node);
}

async function renderInput(node: ElementNode, walk: Walk): Promise<Json> {
  const { tag: owner, props } = node;
  if (SELECTS.includes(owner)) return renderSelect(node, walk);
  const { required } = props as { required?: boolean };
  const input = walk.add({ custom_id: walk.customId(inputName(node, walk), owner), required }, node);
  switch (owner) {
    case "TextInput": {
      const { paragraph, minLength, maxLength, placeholder, value } = props as {
        paragraph?: boolean;
        minLength?: number;
        maxLength?: number;
        placeholder?: string;
        value?: string;
      };
      checkWhole(owner, "minLength", minLength, 0, LIMITS.inputLength);
      checkWhole(owner, "maxLength", maxLength, 1, LIMITS.inputLength);
      check((minLength ?? 0) <= (maxLength ?? LIMITS.inputLength), "<TextInput> minLength is greater than maxLength");
      checkText(owner, "placeholder", placeholder, LIMITS.inputPlaceholder);
      checkText(owner, "value", value, maxLength ?? LIMITS.inputLength);
      return Object.assign(input, { type: 4, style: paragraph ? 2 : 1 }, json({ min_length: minLength, max_length: maxLength, placeholder, value }));
    }
    case "RadioGroup":
      return Object.assign(input, { type: 21, options: await renderOptions(node, 2, LIMITS.groupOptions) });
    case "CheckboxGroup": {
      const options = await renderOptions(node, 1, LIMITS.groupOptions);
      minMax(node, input, walk, options.length, options.length);
      return Object.assign(input, { type: 22, options });
    }
    case "Checkbox":
      check(required === undefined, "<Checkbox> is never required");
      return Object.assign(input, json({ type: 23, default: props.default }));
  }
  // FileUpload, the last of INPUTS.
  const fileTypes = props.fileTypes as string[] | undefined;
  const types = fileTypes && unique(fileTypes);
  must(!types || (types.length <= 10 && types.every((t) => FILE_TYPE.test(t))), owner, "fileTypes", 'up to 10 of "image", "video", "audio" or extensions like ".pdf"');
  minMax(node, input, walk, LIMITS.files, 1);
  return Object.assign(input, json({ type: 19, file_types: types }));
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
