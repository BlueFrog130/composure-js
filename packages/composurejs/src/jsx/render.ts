// The one validation walk (ADR 0004): flattens the tree, checks placement and Discord's Limits,
// collects Uploads, and emits component JSON. Every error names the rule and the tags involved.
import type { APIMessageTopLevelComponent, APIModalInteractionResponseCallbackData } from "discord-api-types/v10";
import { type AllowedMentions, type Emoji, isUpload, type Upload } from "../message-parts.ts";
import { MessageFlags } from "../discord.ts";
import { prefixOf, withRoute } from "../codec.ts";
import { localRef, uncompiledHandler } from "../handlers.ts";
import { RenderError } from "../errors.ts";
import type { Choices } from "../options.ts";
import { ACCESSORY, INPUTS, SELECTS } from "../tags.ts";
import { createNode, type Child, type ElementNode, isNode } from "./node.ts";

/** Discord's limits, checked before it sees a message. */
export const LIMITS = {
  components: 40,
  contentLength: 2000,
  textLength: 4000,
  rowButtons: 5,
  selectOptions: 25,
  groupOptions: 10,
  customId: 100,
  buttonLabel: 80,
  emojiName: 32,
  url: 512,
  optionText: 100,
  placeholder: 150,
  sectionTexts: 3,
  galleryItems: 10,
  mediaDescription: 1024,
  files: 10,
  fileTypes: 10,
  modalTitle: 45,
  modalComponents: 5,
  labelText: 45,
  labelDescription: 100,
  inputPlaceholder: 100,
  inputLength: 4000,
  mediaUrl: 2048,
  /** The largest numeric `id` of a component. */
  componentId: 2 ** 31 - 1,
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

  /** A component of a tag, with the props in {@link SENT}; counted toward the 40. */
  add(type: number, node: ElementNode): Json {
    this.components++;
    const out: Json = { type, ...sent(node) };
    // 0 is the same as none.
    if (out.id) this.once(`id ${out.id as number}`, node.tag);
    return out;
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

function checkIds(owner: string, field: string, ids: readonly string[], max: number): void {
  must(ids.length <= max && ids.every((id) => SNOWFLAKE.test(id)), owner, field, `up to ${max} ids`);
}

function checkCount(owner: string, what: string, count: number, max: number, min = 1): void {
  check(count >= min && count <= max, `A ${tag(owner)} holds ${min}-${max} ${what}, this one has ${count}`);
}

/** Any scheme: which ones Discord takes is for it to say. */
function checkUrl(owner: string, field: string, url: string, max: number): void {
  checkText(owner, field, url, max, 1);
  must(url.startsWith("attachment://") || URL.canParse(url), owner, field, "a full URL");
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

function checkWhole(owner: string, field: string, value: unknown, max: number): void {
  must(value === undefined || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max), owner, field, `a whole number, 0-${max}`);
}

/** Props sent as they are by every tag that has them. */
const SENT = ["id", "spoiler", "divider", "disabled", "required", "default", "placeholder", "description"];

function sent({ tag: owner, props }: ElementNode): Json {
  const out: Json = {};
  for (const prop of SENT) if (props[prop] !== undefined) out[prop] = props[prop];
  const { placeholder, description } = out as { placeholder?: string; description?: string };
  checkWhole(owner, "id", out.id, LIMITS.componentId);
  checkText(owner, "placeholder", placeholder, owner === "TextInput" ? LIMITS.inputPlaceholder : LIMITS.placeholder);
  checkText(owner, "description", description, "src" in props ? LIMITS.mediaDescription : LIMITS.labelDescription, owner === "Option" ? 0 : 1);
  return out;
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
      if (text.trim() !== "") out.push(await renderText(createNode("Text", { content: text }), walk));
      text = "";
      if (child) out.push(await one(child));
    }
  }
  return out;
}

/** What goes at the top of a message and, but for itself, in a `<Container>`. */
const BLOCKS: Record<string, (node: ElementNode, walk: Walk) => Json | Promise<Json>> = {
  Text: renderText,
  Container: renderContainer,
  Section: renderSection,
  Row: renderRow,
  Gallery: renderGallery,
  Separator: renderSeparator,
  File: renderFile,
};

const renderBlocks = (children: readonly Flat[], parent: "Container" | undefined, walk: Walk): Promise<Json[]> =>
  renderChildren(children, walk, (child) => {
    const block = BLOCKS[child.tag];
    if (!block || child.tag === parent) throw misplaced(child, parent);
    return block(child, walk);
  });

/** The tags inside a tag that takes only `tags`; the blanks JSX leaves between them are dropped. */
async function tagsOf(node: ElementNode, tags: readonly string[]): Promise<ElementNode[]> {
  const out: ElementNode[] = [];
  for (const child of await childrenOf(node)) {
    if (typeof child === "string" ? child.trim() !== "" : !tags.includes(child.tag)) throw misplaced(child, node.tag);
    if (typeof child !== "string") out.push(child);
  }
  return out;
}

async function renderText(node: ElementNode, walk: Walk): Promise<Json> {
  const content = typeof node.props.content === "string" ? node.props.content : await textOf(node);
  check(content.trim() !== "", "<Text> is empty; Discord rejects empty text");
  walk.textLength += content.length;
  return { ...walk.add(10, node), content };
}

async function renderContainer(node: ElementNode, walk: Walk): Promise<Json> {
  const container = walk.add(17, node);
  const { accentColor } = node.props;
  checkWhole(node.tag, "accentColor", accentColor, 0xffffff);
  if (accentColor !== undefined) container.accent_color = accentColor;
  const components = (container.components = await renderBlocks(await childrenOf(node), "Container", walk));
  check(components.length > 0, "<Container> is empty");
  return container;
}

async function renderSection(node: ElementNode, walk: Walk): Promise<Json> {
  const section = walk.add(9, node);
  const components = (section.components = await renderChildren(await childrenOf(node), walk, (child) => {
    if (child.tag === "Text") return renderText(child, walk);
    if (ACCESSORY.includes(child.tag)) throw new RenderError(`${tag(child.tag)} goes in <Section accessory={..}>, not inside <Section>`);
    throw misplaced(child, node.tag);
  }));
  checkCount(node.tag, "blocks of text", components.length, LIMITS.sectionTexts);

  const accessory = await flatten(node.props.accessory as Child, node.tag);
  const [only] = accessory;
  check(accessory.length === 1 && typeof only === "object", "<Section> needs exactly one accessory: a <Button> or <Thumbnail>");
  const acc = only as ElementNode;
  check(ACCESSORY.includes(acc.tag), `${tag(acc.tag)} cannot be a <Section> accessory; use a <Button> or <Thumbnail>`);
  section.accessory = await (acc.tag === "Button" ? renderButton : renderThumbnail)(acc, walk);
  return section;
}

async function renderRow(node: ElementNode, walk: Walk): Promise<Json> {
  const row = walk.add(1, node);
  const nodes = await tagsOf(node, ["Button", ...SELECTS]);
  const select = nodes.find((n) => n.tag !== "Button");
  if (select) {
    check(nodes.length === 1, "A select must be alone in its <Row>");
    row.components = [await renderSelect(select, walk)];
  } else {
    checkCount(node.tag, "<Button>s", nodes.length, LIMITS.rowButtons);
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
  };
  const label = p.label ?? ((await textOf(node)).trim() || undefined);
  const button = walk.add(2, node);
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
  if (label !== undefined) button.label = label;
  if (p.emoji !== undefined) button.emoji = emoji(node.tag, p.emoji);
  return button;
}

function emoji(owner: string, value: Emoji): Json {
  const custom = typeof value === "string" && /^<(a?):([\w~]+):(\d+)>$/.exec(value);
  const parts = custom ? { id: custom[3], name: custom[2], ...(custom[1] && { animated: true }) } : typeof value === "string" ? { name: value } : { ...value };
  const { id, name = "" } = parts;
  // An id alone is enough: Discord finds the emoji by it.
  must(Boolean(id ? SNOWFLAKE.test(id) : name) && name.length <= LIMITS.emojiName, owner, "emoji", '"👍", "<:name:id>" or { id, name }');
  return parts;
}

const SELECT_TYPES: Record<string, number> = { StringSelect: 3, UserSelect: 5, RoleSelect: 6, MentionableSelect: 7, ChannelSelect: 8 };
const DEFAULT_TYPE: Record<string, string> = { UserSelect: "user", RoleSelect: "role", ChannelSelect: "channel" };

async function renderSelect(node: ElementNode, walk: Walk): Promise<Json> {
  const { tag: owner, props } = node;
  const { defaultValues, channelTypes } = props as { defaultValues?: (string | { id: string; type: string })[]; channelTypes?: number[] };
  const select = walk.add(SELECT_TYPES[owner]!, node);
  select.custom_id = walk.customId(walk.modal ? inputName(node, walk) : handlerId(node, "onSelect", walk), owner);
  for (const prop of walk.modal ? ["disabled"] : ["required", "name"]) {
    check(props[prop] === undefined, `${tag(owner)} ${prop} only applies in ${walk.modal ? "messages" : "modals"}`);
  }

  if (owner === "StringSelect") {
    const options = (select.options = await renderOptions(node, 1, LIMITS.selectOptions));
    range(node, "Values", select, walk, options.length, 1);
    return select;
  }
  const [min, max] = range(node, "Values", select, walk, LIMITS.selectOptions, 1);
  if (defaultValues?.length) {
    const defaults = defaultValues.map((v) => (typeof v === "string" ? { id: v, type: DEFAULT_TYPE[owner] } : v));
    const ids = defaults.map((v) => v.id);
    checkIds(owner, "defaultValues", ids, max);
    check(ids.length >= min, `${tag(owner)} has fewer defaultValues than minValues`);
    select.default_values = defaults;
  }
  if (channelTypes) select.channel_types = unique(channelTypes);
  return select;
}

/** Sends `min..` and `max..`, up to `ceiling`, and returns what they come to; `most` is Discord's maximum when none is set. */
function range({ tag: owner, props }: ElementNode, what: "Values" | "Length", input: Json, walk: Walk, ceiling: number, most = ceiling): [min: number, max: number] {
  const min = props[`min${what}`] as number | undefined;
  const max = props[`max${what}`] as number | undefined;
  const out: [number, number] = [min ?? (what === "Values" ? 1 : 0), max ?? most];
  const ok = out.every(Number.isInteger) && out[0] >= 0 && out[0] <= out[1] && out[1] >= 1 && out[1] <= ceiling;
  check(ok, `${tag(owner)} min${what} is ${out[0]} and max${what} ${out[1]}; they must be whole numbers up to ${ceiling}, min${what} no more than max${what}`);
  const key = what.toLowerCase();
  if (min !== undefined) input[`min_${key}`] = min;
  if (max !== undefined) input[`max_${key}`] = max;
  // A modal input is required unless it says otherwise, and Discord rejects a required one that takes nothing.
  if (walk.modal && min === 0 && what === "Values") {
    check(!input.required, `${tag(owner)} is required, so minValues cannot be 0`);
    input.required = false;
  }
  return out;
}

/** `options={choices}` first, then `<Option>` children. */
async function renderOptions(node: ElementNode, min: number, max: number): Promise<Json[]> {
  const out: Json[] = ((node.props.options as Choices<string> | undefined) ?? []).map(({ name, value }) => ({ label: name, value }));
  for (const child of await tagsOf(node, ["Option"])) {
    const p = child.props as { label?: string; emoji?: Emoji };
    const option: Json = { label: p.label ?? (await textOf(child)).trim(), value: child.props.value, ...sent(child) };
    if (p.emoji !== undefined) {
      check(SELECTS.includes(node.tag), `<Option> emoji only applies in selects, not in ${tag(node.tag)}`);
      option.emoji = emoji(child.tag, p.emoji);
    }
    out.push(option);
  }
  checkCount(node.tag, "options", out.length, max, min);
  const values = new Set<unknown>();
  for (const { label, value } of out as { label: string; value?: string }[]) {
    checkText("Option", "value", value ?? "", LIMITS.optionText, 1);
    checkText("Option", "label", label, LIMITS.optionText, 1);
    check(!values.has(value), `${tag(node.tag)} has two options with value "${value!}"`);
    values.add(value);
  }
  return out;
}

const mediaOf = (node: ElementNode, walk: Walk) => ({ url: walk.media(node.props.src, node.tag) });

const renderThumbnail = (node: ElementNode, walk: Walk): Json => ({ ...walk.add(11, node), media: mediaOf(node, walk) });

async function renderGallery(node: ElementNode, walk: Walk): Promise<Json> {
  const items = (await tagsOf(node, ["Item"])).map((item) => ({ ...sent(item), media: mediaOf(item, walk) }));
  checkCount(node.tag, "<Item>s", items.length, LIMITS.galleryItems);
  return { ...walk.add(12, node), items };
}

function renderSeparator(node: ElementNode, walk: Walk): Json {
  const { spacing } = node.props;
  return { ...walk.add(14, node), ...(spacing !== undefined && { spacing: spacing === "large" ? 2 : 1 }) };
}

function renderFile(node: ElementNode, walk: Walk): Json {
  const { src } = node.props;
  check(isUpload(src) || (typeof src === "string" && src.startsWith("attachment://")), "<File> src must be an Upload or attachment://<name>");
  return { ...walk.add(13, node), file: mediaOf(node, walk) };
}

/** `allowedMentions` as Discord takes it, checked. */
export function allowedMentions(a: AllowedMentions): Json {
  const out: Json = { parse: a.parse ?? [] };
  if (a.repliedUser !== undefined) out.replied_user = a.repliedUser;
  for (const kind of ["users", "roles"] as const) {
    const ids = a[kind] && unique(a[kind]);
    if (!ids) continue;
    out[kind] = ids;
    checkIds("Message", `allowedMentions ${kind}`, ids, LIMITS.mentions);
    check(ids.length === 0 || !a.parse?.includes(kind), `<Message> allowedMentions takes ${kind} or parse: ["${kind}"], not both`);
  }
  return out;
}

// ---- Modals --------------------------------------------------------------------------------

async function renderModal(node: ElementNode, route: string | undefined): Promise<ModalData> {
  const walk = new Walk(true, route);
  const p = node.props as { title?: string; customId?: string; form?: unknown; values?: unknown };
  const form = (p.form as Record<symbol, unknown> | undefined)?.[FORM] as ((values: Record<string, unknown>) => ElementNode[]) | undefined;
  check(p.form === undefined || typeof form === "function", "<Modal> form must be made with form({ .. })");
  check(p.values === undefined || p.form !== undefined, "<Modal> values prefill a form; there is no form");
  checkText("Modal", "title", p.title ?? "", LIMITS.modalTitle, 1);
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
  checkCount(node.tag, "<Label>s and <Text>s", components.length, LIMITS.modalComponents);
  walk.checkTextLength();
  return { custom_id: customId, title: p.title!, components } as unknown as ModalData;
}

async function renderLabel(node: ElementNode, walk: Walk): Promise<Json> {
  const { text: label } = node.props as { text?: string };
  checkText(node.tag, "text", label ?? "", LIMITS.labelText, 1);
  const inputs = await tagsOf(node, INPUTS);
  check(inputs.length === 1, `<Label> holds exactly one input, "${label!}" has ${inputs.length}`);
  return { ...walk.add(18, node), label, component: await renderInput(inputs[0]!, walk) };
}

const INPUT_TYPES: Record<string, number> = { TextInput: 4, FileUpload: 19, RadioGroup: 21, CheckboxGroup: 22, Checkbox: 23 };

async function renderInput(node: ElementNode, walk: Walk): Promise<Json> {
  const { tag: owner, props } = node;
  if (SELECTS.includes(owner)) return renderSelect(node, walk);
  const input = walk.add(INPUT_TYPES[owner]!, node);
  input.custom_id = walk.customId(inputName(node, walk), owner);
  switch (owner) {
    case "TextInput": {
      const [, max] = range(node, "Length", input, walk, LIMITS.inputLength);
      checkText(owner, "value", props.value as string | undefined, max);
      if (props.value !== undefined) input.value = props.value;
      input.style = props.paragraph ? 2 : 1;
      break;
    }
    case "RadioGroup":
      input.options = await renderOptions(node, 2, LIMITS.groupOptions);
      break;
    case "CheckboxGroup": {
      const options = (input.options = await renderOptions(node, 1, LIMITS.groupOptions));
      range(node, "Values", input, walk, options.length);
      break;
    }
    case "Checkbox":
      check(props.required === undefined, "<Checkbox> is never required");
      break;
    case "FileUpload": {
      const types = props.fileTypes as string[] | undefined;
      if (types) input.file_types = unique(types);
      must(
        !types || (types.length <= LIMITS.fileTypes && types.every((t) => FILE_TYPE.test(t))),
        owner,
        "fileTypes",
        `up to ${LIMITS.fileTypes} of image, video, audio and extensions (.pdf)`,
      );
      range(node, "Values", input, walk, LIMITS.files, 1);
    }
  }
  return input;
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
