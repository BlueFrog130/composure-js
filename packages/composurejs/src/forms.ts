// Forms (ADR 0028): a modal's inputs defined once, from which the modal is rendered and its
// submitted values typed and parsed. Each Field becomes a <Label> around one input; a Field that
// parses its value (numbers) or resolves it (users, roles, channels) says so in its input's
// custom_id, so a modal still open across a deploy decodes the same way. The values are then checked
// against the Form as it is now, so the handler only ever sees what its types say.
import { joinFields } from "./codec.ts";
import { AppConfigError, UserError } from "./errors.ts";
import { checkRange, type ModalValues, SUBMITTED } from "./handlers.ts";
import { createNode, type ElementNode } from "./jsx/node.ts";
import { LIMITS } from "./jsx/render.ts";
import type { Attachment, Choices, PartialChannel, ResolvedUser, Role } from "./options.ts";

/** What one Field renders and how its value comes back. */
export interface FieldSpec {
  readonly kind: "text" | "integer" | "number" | "radio" | "select" | "checkboxes" | "checkbox" | "user" | "role" | "mentionable" | "channel" | "files";
  /** The field's title; 1-45 characters. */
  readonly label: string;
  /** Under the title; max 100 characters. */
  readonly description?: string | undefined;
  readonly required: boolean;
  readonly choices?: Choices<string> | undefined;
  readonly placeholder?: string | undefined;
  readonly paragraph?: boolean | undefined;
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly channelTypes?: readonly number[] | undefined;
  readonly fileTypes?: readonly string[] | undefined;
}

/** A Field: `T` is the value `onSubmit` receives, `P` what `values` prefills it with. */
export class Field<T, P = T> {
  declare readonly __value: T;
  declare readonly __prefill: P;

  constructor(readonly spec: FieldSpec) {}

  /** The user may leave it empty: `undefined`, or an empty list for Fields that take several. */
  optional(): Field<T extends readonly unknown[] ? T : T | undefined, P> {
    if (this.spec.kind === "checkbox") throw new AppConfigError("A checkbox Field is never required; it is false when unchecked");
    return new Field({ ...this.spec, required: false });
  }
}

type AnyField = Field<any, any>;
type Fields = Record<string, AnyField>;

/** The values `onSubmit` receives from a Form's Fields. */
export type FormValues<F extends Fields> = { -readonly [K in keyof F]: F[K]["__value"] };
/** What `values` on `<Modal form>` prefills, by Field. */
export type FormPrefill<F extends Fields> = { -readonly [K in keyof F]?: F[K]["__prefill"] | undefined };

/** Holds the Form's renderer, so render reaches it without bundling Forms for bots that use none. */
export const FORM = Symbol.for("composurejs.form");

/** A typed definition of a modal's inputs, made with {@link form}. */
export interface Form<V = Record<string, unknown>, P = Partial<V>> {
  /** Renders the Form's Labels, prefilled. */
  readonly [FORM]: (values: Record<string, unknown>) => ElementNode[];
  /** Checks what a modal submits, throwing a User Error for what the Form does not allow. */
  readonly [SUBMITTED]: (values: ModalValues) => ModalValues;
  readonly fields: Readonly<Record<string, FieldSpec>>;
  /** Types only. */
  readonly __values?: V;
  /** Types only. */
  readonly __prefill?: P;
}

export function isForm(value: unknown): value is Form {
  return typeof value === "object" && value !== null && typeof (value as Partial<Form>)[FORM] === "function";
}

/** Field keys are input custom_ids: letters, digits, `_` and `-`. */
const KEY = /^[A-Za-z][\w-]{0,39}$/;

/**
 * A Form: `<Modal title=".." form={feedback} onSubmit={(c, v) => ..}>` renders a `<Label>` per Field
 * and types `v` from them. Up to 5 Fields (with any `<Text>` children of the modal).
 * Defined at module scope, it also checks what is submitted, so `v` holds only what the Fields allow,
 * even when a deploy changed them while the modal was open.
 */
export function form<const F extends Fields>(fields: F): Form<FormValues<F>, FormPrefill<F>> {
  const specs: Record<string, FieldSpec> = {};
  for (const [key, f] of Object.entries(fields)) {
    if (!KEY.test(key)) throw new AppConfigError(`Form field "${key}": keys are 1-40 letters, digits, "_" or "-", starting with a letter`);
    if (!(f instanceof Field)) throw new AppConfigError(`Form field "${key}" is not a Field; make it with field.text(..), field.radio(..), ...`);
    const { length } = marked(key, f.spec);
    if (length > LIMITS.customId) {
      throw new AppConfigError(
        `Form field "${key}": its key, label, min and max make a custom_id of ${length} characters; the limit is ${LIMITS.customId}. Shorten the key or the label`,
      );
    }
    specs[key] = f.spec;
  }
  const made: Form<FormValues<F>, FormPrefill<F>> = { [FORM]: (values) => formLabels(made, values), [SUBMITTED]: (values) => submittedValues(specs, values), fields: specs };
  return made;
}

interface Labeled {
  /** The field's title; 1-45 characters. */
  label: string;
  /** Under the title; max 100 characters. */
  description?: string;
}

const make = <T, P = T>(kind: FieldSpec["kind"], options: Labeled & Omit<Partial<FieldSpec>, "kind" | "required">) => new Field<T, P>({ ...options, kind, required: true });

/** Field builders for {@link form}. Every Field is required unless `.optional()`. */
export const field = {
  /** Text: single-line, or `paragraph`. */
  text: (options: Labeled & { paragraph?: boolean; minLength?: number; maxLength?: number; placeholder?: string }) => make<string>("text", options),
  /** A whole number typed as text, checked against `min` / `max` on submit. */
  integer: (options: Labeled & { min?: number; max?: number; placeholder?: string }) => make<number>("integer", options),
  /** A number typed as text, checked against `min` / `max` on submit. */
  number: (options: Labeled & { min?: number; max?: number; placeholder?: string }) => make<number>("number", options),
  /** Pick one of `choices`. */
  radio: <const V extends string>(choices: Choices<V>, options: Labeled) => make<V>("radio", { ...options, choices }),
  /** A select of `choices`; `min` / `max` selections (default 1). */
  select: <const V extends string>(choices: Choices<V>, options: Labeled & { min?: number; max?: number; placeholder?: string }) => make<V[]>("select", { ...options, choices }),
  /** Pick any of `choices` (up to 10). */
  checkboxes: <const V extends string>(choices: Choices<V>, options: Labeled & { min?: number; max?: number }) => make<V[]>("checkboxes", { ...options, choices }),
  /** One yes/no box: `true` when checked. */
  checkbox: (options: Labeled) => make<boolean>("checkbox", options),
  /** Users of the server, resolved; prefilled by id. */
  user: (options: Labeled & { min?: number; max?: number; placeholder?: string }) => make<ResolvedUser[], string[]>("user", options),
  /** Roles of the server, resolved; prefilled by id. */
  role: (options: Labeled & { min?: number; max?: number; placeholder?: string }) => make<Role[], string[]>("role", options),
  /** Users and roles, resolved; prefilled by `{ id, type }`. */
  mentionable: (options: Labeled & { min?: number; max?: number; placeholder?: string }) =>
    make<(ResolvedUser | Role)[], { id: string; type: "user" | "role" }[]>("mentionable", options),
  /** Channels, resolved; `types` restricts which (`ChannelType` numbers). Prefilled by id. */
  channel: (options: Labeled & { min?: number; max?: number; placeholder?: string; types?: readonly number[] }) => {
    const { types, ...rest } = options;
    return make<PartialChannel[], string[]>("channel", { ...rest, channelTypes: types });
  },
  /** Uploaded files; `types` like `["image", ".pdf"]`. Cannot be prefilled. */
  files: (options: Labeled & { min?: number; max?: number; types?: readonly string[] }) => {
    const { types, ...rest } = options;
    return make<Attachment[], never>("files", { ...rest, fileTypes: types });
  },
};

/** Marks an input's custom_id with how its value is decoded: `name~kind:args`. Read by `modalValues`. */
export function marked(name: string, spec: FieldSpec): string {
  switch (spec.kind) {
    case "integer":
    case "number":
      return `${name}~${joinFields([spec.kind === "integer" ? "n" : "d", spec.min === undefined ? "" : String(spec.min), spec.max === undefined ? "" : String(spec.max), spec.label])}`;
    case "user":
    case "role":
    case "mentionable":
    case "channel":
      return `${name}~r`;
  }
  return name;
}

const TAGS: Record<FieldSpec["kind"], string> = {
  text: "TextInput",
  integer: "TextInput",
  number: "TextInput",
  radio: "RadioGroup",
  select: "StringSelect",
  checkboxes: "CheckboxGroup",
  checkbox: "Checkbox",
  user: "UserSelect",
  role: "RoleSelect",
  mentionable: "MentionableSelect",
  channel: "ChannelSelect",
  files: "FileUpload",
};

const isNumber = ({ kind }: FieldSpec) => kind === "integer" || kind === "number";

/** The `<Label>`s a Form renders, prefilled with `values`. */
export function formLabels(form: Form, values: Record<string, unknown> = {}): ElementNode[] {
  return Object.entries(form.fields).map(([name, spec]) => {
    const { label, description, choices } = spec;
    const prefill = values[name];
    const tag = TAGS[spec.kind];
    const number = isNumber(spec);
    const input = createNode(tag, {
      name: marked(name, spec),
      // Required is Discord's default.
      required: spec.required ? undefined : false,
      placeholder: spec.placeholder,
      paragraph: spec.paragraph,
      minLength: spec.minLength,
      maxLength: number ? 32 : spec.maxLength,
      // A number's range goes in its name, and is checked on submit.
      minValues: number ? undefined : spec.min,
      maxValues: number ? undefined : spec.max,
      channelTypes: spec.channelTypes,
      fileTypes: spec.fileTypes,
      value: tag === "TextInput" && prefill !== undefined ? String(prefill) : undefined,
      default: spec.kind === "checkbox" && prefill === true ? true : undefined,
      defaultValues: !choices && Array.isArray(prefill) ? prefill : undefined,
      children: choices?.map(({ name, value }) => {
        const picked = Array.isArray(prefill) ? prefill.includes(value) : prefill === value;
        return createNode("Option", { value, label: name, default: picked || undefined });
      }),
    });
    return createNode("Label", { text: label, description, children: input });
  });
}

function submittedValues(fields: Record<string, FieldSpec>, values: ModalValues): ModalValues {
  const out = { ...values };
  for (const key in fields) out[key] = submittedValue(fields[key]!, values[key], key in values);
  return out;
}

/** One Field's value, as its type says. Discord checks most of this; a modal opened before a deploy was made from another Form. */
function submittedValue(spec: FieldSpec, value: unknown, present: boolean): unknown {
  const { kind, label, choices, min, max } = spec;
  const fail = (what: string): never => {
    throw new UserError(`"${label}" ${what}.`);
  };
  const changed = () => fail("has changed since you opened this form. Open it again");
  if (kind === "checkbox") return value === true;

  const number = isNumber(spec);
  const several = kind !== "text" && kind !== "radio" && !number;
  const all = several ? (value ?? []) : value === undefined ? [] : [value];
  if (!Array.isArray(all)) return changed();
  if (all.length === 0) {
    if (spec.required && !(several && min === 0)) return present ? fail("is required") : changed();
    return several ? all : undefined;
  }
  const type = several ? "object" : number ? "number" : "string";
  if (!all.every((v) => (choices ? choices.some((c) => c.value === v) : typeof v === type))) changed();

  if (several) {
    const most = max ?? (kind === "checkboxes" ? choices!.length : 1);
    if (min && all.length < min) fail(`needs at least ${min}`);
    if (all.length > most) fail(`takes at most ${most}`);
  } else if (number) {
    if (kind === "integer" && !Number.isInteger(value)) changed();
    checkRange(label, value as number, min, max);
  } else if (kind === "text") {
    // Discord may count an emoji as one or two, so the count that lets more through decides.
    checkRange(label, (value as string).length, spec.minLength, undefined, " characters");
    checkRange(label, [...(value as string)].length, undefined, spec.maxLength, " characters");
  }
  return value;
}
