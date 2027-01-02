// Inline Handlers (ADR 0015). @composurejs/vite hoists every `onClick` / `onSelect` / `onSubmit`
// written as a function into a module-level `__handler(id, captures, make, where)` and rewrites its
// site to `ref.bind([values])`; a local function an `on*` prop names, or a function on a component's
// own `on*` prop, stays one and is tagged, `ref.local(fn, () => [values])`: its reference is made
// when it renders. Registering happens when the module loads, so every handler a bot's bundle
// contains is known before its first click. A `custom_id` is `id:capturedValue:..`, with the Owning
// Route after the id, `id~route:..` (ADR 0026).
import type { APIInteractionDataResolved, APIMessageComponentInteraction, APIModalSubmitInteraction } from "discord-api-types/v10";
import { decodeValue, encodeValue, FAIL, type Fail, joinFields, prefixOf, splitFields } from "./codec.ts";
import type { Context } from "./context.ts";
import { InteractionType } from "./discord.ts";
import { RenderError, UserError } from "./errors.ts";
import { resolveUser } from "./options.ts";
import type { Output } from "./response.ts";
import { ComponentType } from "./tags.ts";
import type { Env, MaybePromise, RegisteredEnv } from "./types.ts";

export type ComponentContext<E extends Env = RegisteredEnv> = Context<E, APIMessageComponentInteraction>;
export type ModalContext<E extends Env = RegisteredEnv> = Context<E, APIModalSubmitInteraction>;

/** The `custom_id` of a placed handler. */
export type HandlerRef = string & {};

type Bivariant<A extends unknown[], R> = { bivarianceHack(...args: A): R }["bivarianceHack"];

/** `onClick`: answers a button click. Returning a View updates the clicked message. */
export type ClickHandler = Bivariant<[c: ComponentContext<RegisteredEnv<any>>], MaybePromise<Output>>;
/**
 * `onSelect`: answers a select. A `<StringSelect>` passes strings, typed from `options={Choices}`;
 * otherwise annotate them (`(c, values: Topping[]) => ..`). The others pass what was chosen, resolved.
 */
export type SelectHandler<V = string> = Bivariant<[c: ComponentContext<RegisteredEnv<any>>, values: V[]], MaybePromise<Output>>;
/** `onSubmit`: answers a modal. Values are typed from `form={..}`; otherwise by input `name`, annotated (`(c, v: { reason: string }) => ..`). */
export type SubmitHandler<V = ModalValues> = Bivariant<[c: ModalContext<RegisteredEnv<any>>, values: V], MaybePromise<Output>>;

/**
 * Submitted values by input `name`: a string for text inputs and radio groups (`undefined` when
 * left empty), a boolean for checkboxes, a list for selects and checkbox groups, resolved
 * attachments for file uploads.
 */
export type ModalValues = Record<string, unknown>;

/** Where a Form (forms.ts) keeps its check of submitted values: looked up, so bots without Forms do not bundle it. */
export const SUBMITTED = Symbol("composurejs.form.submitted");

interface Handler {
  readonly id: string;
  /** The paths read, in custom_id order: `item.id`, or `user?.name` where there may be no `user`. */
  readonly captures: readonly string[];
  readonly where: string;
  make(captures: Record<string, any>): (...args: any[]) => unknown;
  /** The Form of the `<Modal>` an `onSubmit` is written in, when it is a module-level one. */
  form?: (() => { [SUBMITTED]?(values: ModalValues): ModalValues } | undefined) | undefined;
}

const registry = new Map<string, Handler>();

/** Where a tagged local function keeps the making of its reference. */
const LOCAL = Symbol("composurejs.handler");

const PLUGIN_HINT = "Inline Handlers are compiled by @composurejs/vite, which must be in the build (vite.config.ts: plugins: [composure()])";

/** @internal The call @composurejs/vite writes for each Inline Handler. */
export function __handler(id: string, captures: readonly string[], make: Handler["make"], where = id, form?: Handler["form"]) {
  const existing = registry.get(id);
  // The same module evaluated again (HMR, tests) replaces its own handlers; another module may not.
  if (existing && existing.where.split(":")[0] !== where.split(":")[0]) {
    throw new RenderError(`Handler id "${id}" is used twice: in ${existing.where} and in ${where}`);
  }
  registry.set(id, { id, captures, make, where, form });
  /** The `custom_id` carrying the captured values, checked for the 100-character limit at render. */
  const bind = (values: readonly unknown[]): HandlerRef => {
    const fields = values.map((value, i) => {
      const encoded = encodeValue(value);
      if (encoded === undefined) {
        const path = captures[i]!.replaceAll("?", "");
        const hint =
          typeof value === "function"
            ? LOCAL in value
              ? `pass it on as the prop itself (onClick={${path}}), since a handler cannot call another`
              : "define it at module scope, where the hoisted handler can reach it"
            : `capture strings, numbers or booleans (like \`${path}.id\`), or load the rest from an id inside the handler`;
        throw new RenderError(`The handler in ${where} captures \`${path}\`, which is ${describe(value)}; ${hint}`);
      }
      return encoded;
    });
    return fields.length > 0 ? `${id}:${joinFields(fields)}` : id;
  };
  return {
    bind,
    /** Tags a local function (`const inc = (c) => ..`) as this handler; its Captures are read when it renders. */
    local: <F extends object>(fn: F, values: () => readonly unknown[]): F => tag(fn, () => bind(values())),
  };
}

/**
 * @internal The call @composurejs/vite writes for a function on a component's own `on*` prop that
 * cannot be a handler (ADR 0036). It may never be one, so only placing it on a tag throws `why`.
 */
export function __unhoistable<F extends object>(fn: F, why: string): F {
  return tag(fn, () => {
    throw new RenderError(why);
  });
}

const tag = <F extends object>(fn: F, value: () => HandlerRef): F => Object.defineProperty(fn, LOCAL, { value, configurable: true });

/** The `custom_id` of a local function the build tagged as a handler; undefined for any other function. */
export function localRef(fn: object): HandlerRef | undefined {
  return (fn as { [LOCAL]?: () => HandlerRef })[LOCAL]?.();
}

const describe = (value: unknown) =>
  Array.isArray(value) ? "an array" : typeof value === "function" ? "a function" : typeof value === "object" ? "an object" : `a ${typeof value} that cannot be carried`;

/**
 * Gives an Inline Handler a stable id of your choosing: `onClick={named("toggle-role", (c) => ..)}`.
 * Generated ids change when the handler moves or captures something new, turning buttons already
 * sent into "outdated"; name the handlers of messages meant to last (role menus, polls). A handler
 * that already moved keeps its buttons with the generated id it had, as the build prints it:
 * `named("_gSRbP8h", (c) => ..)`.
 */
export function named<F extends (...args: any[]) => unknown>(id: string, handler: F): F {
  void handler;
  throw new RenderError(`named("${id}", ..): ${PLUGIN_HINT}`);
}

/**
 * Thrown at render when an `on*` prop is still a function. The plugin compiles every handler it
 * can see, so either it is not in the build or the function arrived some way it cannot follow.
 */
export function uncompiledHandler(prop: string): RenderError {
  return new RenderError(
    `${prop} got a function the build did not compile. Write the handler inline, as a local const or function, at module scope, or with named("id", ..), and pass handler props on unchanged; otherwise check that @composurejs/vite is in the build (vite.config.ts: plugins: [composure()])`,
  );
}

/**
 * Whether a handler wrote `customId`, one this version may no longer have: a registered id, a
 * generated one, or one marked with an Owning Route. A named() handler that is gone and was sent
 * outside any Command left nothing to tell it by.
 */
export function isHandlerId(customId: string): boolean {
  const [id] = prefixOf(customId);
  return registry.has(id) || /^_[\w-]{7}$|^[\w-]{1,32}~[0-9a-z]{5}[01]?$/.test(id);
}

/** Runs the handler a `custom_id` addresses; FAIL when it is unknown or its values do not decode (the Fallback answers). */
export async function dispatchHandler(c: Context<any, any>, customId: string): Promise<Output | Fail> {
  const [id, rest] = prefixOf(customId);
  const handler = registry.get(id);
  const fields = rest === undefined ? [] : splitFields(rest);
  if (!handler || !fields || fields.length !== handler.captures.length) return FAIL;

  const captures: Record<string, unknown> = {};
  for (let i = 0; i < fields.length; i++) {
    const value = decodeValue(fields[i]!);
    if (value === FAIL) return FAIL;
    setPath(captures, handler.captures[i]!, value);
  }
  const interaction = c.interaction as APIMessageComponentInteraction | APIModalSubmitInteraction;
  const data = interaction.data as { component_type?: number; values?: unknown; components?: unknown[]; resolved?: APIInteractionDataResolved };
  const values: unknown[] = Array.isArray(data.values) ? data.values : [];
  // These types choose entities; the others, and ones this version does not know, pass values as sent.
  let extra: unknown =
    data.component_type! >= ComponentType.UserSelect && data.component_type! <= ComponentType.ChannelSelect ? resolveEntities(data.component_type, values, data.resolved) : values;
  if (interaction.type === InteractionType.ModalSubmit) {
    const submitted = modalValues(data.components, data.resolved);
    extra = handler.form?.()?.[SUBMITTED]?.(submitted) ?? submitted;
  }
  return (await handler.make(captures)(c, extra)) as Output;
}

/**
 * Puts a captured value where the handler reads it. A path read with `?.` (`user?.name`) leaves out
 * the objects that were not there either, so `user?.name.trim()` still stops at `user`.
 */
function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  const last = keys.pop()!;
  let at = target;
  for (const key of keys) {
    const name = key.replace("?", "");
    if (value === undefined && name !== key && !at[name]) return;
    at = (at[name] ??= {}) as Record<string, unknown>;
  }
  at[last] = value;
}

interface Submitted {
  type?: number;
  custom_id?: string;
  value?: unknown;
  values?: unknown[];
  component?: Submitted;
  components?: Submitted[];
}

/** A modal submission's values by input `custom_id` (its `name`), from Labels and legacy Action Rows. */
export function modalValues(components: readonly unknown[] | undefined, resolved: APIInteractionDataResolved | undefined): ModalValues {
  const out: ModalValues = {};
  const visit = (c: Submitted) => {
    if (typeof c.custom_id === "string") {
      const [name, value] = decodeInput(c.custom_id, c, resolved);
      out[name] = value;
    }
    if (c.component) visit(c.component);
    for (const child of c.components ?? []) visit(child);
  };
  for (const c of components ?? []) visit(c as Submitted);
  return out;
}

/**
 * An input's name and value. A Form Field's input says how to decode it after a `~` (ADR 0028):
 * `n`/`d` a whole or any number (with min, max and label for the message), `r` resolved entities.
 */
function decodeInput(id: string, input: Submitted, resolved: APIInteractionDataResolved | undefined): [string, unknown] {
  const tilde = id.indexOf("~");
  if (tilde === -1) return [id, valueOf(input, resolved)];
  const name = id.slice(0, tilde);
  const [kind, min, max, label] = splitFields(id.slice(tilde + 1)) ?? [];
  switch (kind) {
    case "n":
    case "d":
      return [name, parseNumber(valueOf(input, resolved), kind === "n", min, max, label ?? name)];
    case "r":
      return [name, resolveEntities(input.type, input.values ?? [], resolved)];
  }
  return [id, valueOf(input, resolved)];
}

/** A number typed into a text input; a User Error naming the field when it is not one in range. */
function parseNumber(raw: unknown, whole: boolean, min: string | undefined, max: string | undefined, label: string): number | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  const value = Number(text);
  if (text === "" || !Number.isFinite(value) || (whole && !/^[+-]?\d+$/.test(text))) throw new UserError(`"${label}" must be ${whole ? "a whole number" : "a number"}.`);
  if (whole && !Number.isSafeInteger(value)) throw new UserError(`"${label}" is too large.`);
  checkRange(label, value, min, max);
  return value;
}

/** A User Error naming the Field when its number is out of range; an empty limit is none. */
export function checkRange(label: string, value: number, min: string | number = "", max: string | number = "", unit = ""): void {
  if (min !== "" && value < Number(min)) throw new UserError(`"${label}" must be at least ${min}${unit}.`);
  if (max !== "" && value > Number(max)) throw new UserError(`"${label}" must be at most ${max}${unit}.`);
}

/** The entities chosen in a select, leaving out any Discord sent no data for. */
function resolveEntities(type: number | undefined, ids: readonly unknown[], resolved: APIInteractionDataResolved | undefined): unknown[] {
  return ids.map((id) => resolveEntity(type, String(id), resolved)).filter(Boolean);
}

/** A selected id as the entity Discord resolved it, by the type of the select. */
function resolveEntity(type: number | undefined, id: string, resolved: APIInteractionDataResolved | undefined): unknown {
  switch (type) {
    case ComponentType.UserSelect:
      return resolveUser(id, resolved);
    case ComponentType.RoleSelect:
      return resolved?.roles?.[id];
    case ComponentType.MentionableSelect:
      return resolveUser(id, resolved) ?? resolved?.roles?.[id];
    case ComponentType.ChannelSelect:
      return resolved?.channels?.[id];
  }
  return undefined;
}

function valueOf(input: Submitted, resolved: APIInteractionDataResolved | undefined): unknown {
  if (input.type === ComponentType.FileUpload) return (input.values ?? []).map((id) => resolved?.attachments?.[id as string]).filter(Boolean);
  if (typeof input.value === "boolean") return input.value;
  if (Array.isArray(input.values)) return input.values;
  return typeof input.value === "string" && input.value !== "" ? input.value : undefined;
}
