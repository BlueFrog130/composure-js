import { type App, internals } from "../app.ts";
import { type Interaction, type InteractionResponse, MessageFlags } from "../discord.ts";
import type { EventContext } from "../events.ts";
import { handleInteraction, runWork } from "../pipeline.ts";
import type { Json } from "../response.ts";
import { ComponentType } from "../tags.ts";
import type { Transport } from "../transport.ts";
import type { BindingsOf, DataOf, Env, MaybePromise, Platform } from "../types.ts";
import { type Buildable, type Chosen, component, type ComponentBuilder, modalSubmit, inputName, type ModalSubmitBuilder, type SubmittedValue } from "./builders.ts";
import { TestKey } from "./key.ts";
import { asSource, type Exchange, messagesAfter, recordExchanges, shownBy } from "./messages.ts";
import { MockTransport, type RecordedFile, type RecordedRequest } from "./transport.ts";

const { StringSelect, UserSelect, RoleSelect, MentionableSelect, ChannelSelect } = ComponentType;
const SELECT_TYPES: readonly number[] = [StringSelect, UserSelect, RoleSelect, MentionableSelect, ChannelSelect];

/** Background Work held until the test runs it. */
export class TestPlatform implements Required<Platform> {
  readonly #pending: Promise<unknown>[] = [];

  waitUntil(promise: Promise<unknown>): void {
    this.#pending.push(promise);
  }

  get pending(): number {
    return this.#pending.length;
  }

  /** Awaits all Background Work, including work it schedules; rethrows the first failure. */
  async runBackground(): Promise<void> {
    while (this.#pending.length > 0) await Promise.all(this.#pending.splice(0));
  }
}

export interface AnswerOptions<E extends Env> {
  env?: BindingsOf<E>;
  /** Bot Data; default: the App's `data` loader run with `env`. */
  data?: DataOf<E>;
  platform?: Platform;
  /** Default: a fresh {@link MockTransport}, so tests never reach Discord. */
  transport?: MockTransport | Transport;
}

let sharedKey: Promise<TestKey> | undefined;

/** What the App runs with in a test: the test's Credentials, and a Transport whose requests are recorded. */
async function setup<E extends Env>(app: App<E>, options: AnswerOptions<E>) {
  const key = await (sharedKey ??= TestKey.generate());
  const env = (options.env ?? {}) as BindingsOf<E>;
  const data = "data" in options ? (options.data as DataOf<E>) : await internals(app).loadData(env);
  const { transport = new MockTransport(), platform = new TestPlatform() } = options;
  const mock = transport instanceof MockTransport ? transport : undefined;
  const exchanges: Exchange[] = [];
  const handle = {
    credentials: { publicKey: key.publicKey, token: "test-bot-token" },
    env,
    data,
    platform,
    transport: recordExchanges(mock?.fetch ?? (transport as Transport), exchanges),
  };
  return { key, mock, platform, exchanges, handle };
}

/** Runs the App on `interaction` the way a platform does: signed request, full pipeline. */
export async function answer<E extends Env>(app: App<E>, interaction: Interaction | Buildable, options: AnswerOptions<E> = {}): Promise<TestResponse> {
  const { key, mock, platform, exchanges, handle } = await setup(app, options);
  const payload = "build" in interaction ? interaction.build() : interaction;
  const response = await handleInteraction(app, await key.request(JSON.stringify(payload)), handle);
  // A 202 means the answer went through the callback endpoint (it carried files).
  const callback = response.status === 202 ? exchanges.find(({ request }) => request.path.endsWith("/callback"))?.request : undefined;
  const res = callback ? TestResponse.of(202, callback.json as InteractionResponse, callback.files, payload) : await TestResponse.from(response, payload);
  return res.withRuntime(mock, platform, exchanges);
}

/** An HTTP answer with helpers for what Discord would show. */
export class TestResponse {
  private constructor(
    readonly status: number,
    /** The parsed JSON body, or for a 202 the payload sent through the callback endpoint. */
    readonly body: InteractionResponse | undefined,
    /** Files sent with the answer. */
    readonly files: RecordedFile[],
    /** The Interaction this answers. */
    readonly interaction: Interaction | undefined,
  ) {}

  static async from(response: Response, interaction?: Interaction): Promise<TestResponse> {
    const text = await response.text();
    const isJson = response.headers.get("content-type")?.includes("application/json");
    return new TestResponse(response.status, isJson && text ? (JSON.parse(text) as InteractionResponse) : undefined, [], interaction);
  }

  #runtime: Runtime = { mock: undefined, platform: undefined, exchanges: [] };

  /** @internal */
  withRuntime(mock: MockTransport | undefined, platform: Platform | undefined, exchanges: readonly Exchange[]): this {
    this.#runtime = { mock, platform, exchanges };
    return this;
  }

  /** The MockTransport the App sent REST requests through (unless the test passed its own Transport). */
  get transport(): MockTransport {
    const { mock } = this.#runtime;
    if (!mock) throw new Error("This answer used the Transport the test passed in");
    return mock;
  }

  /** Runs the Background Work (deferred edits, follow-ups) and returns every REST request sent so far. */
  settle(): Promise<RecordedRequest[]> {
    return requestsAfter(this.#runtime);
  }

  /**
   * Runs the Background Work and returns the message the user has last: the edited original, a
   * follow-up, or the clicked message as it is now. Its buttons, selects and text work as an
   * answer's: `answer(app, (await res.final()).click("Undo"))`. With several, see {@link messages}.
   */
  async final(): Promise<TestResponse> {
    const last = (await this.messages()).at(-1);
    if (!last) throw new Error(`This answer leaves no message (type ${String(this.type)}, status ${this.status}): it was deleted, still shows its loading state, or was never one`);
    return last;
  }

  /**
   * Runs the Background Work and returns every message this Interaction leaves: the original (or
   * the clicked message) and the follow-ups, the last one sent or edited at the end.
   */
  async messages(): Promise<TestResponse[]> {
    const { mock, platform, exchanges } = this.#runtime;
    await this.settle();
    const sent = await messagesAfter(this.body, this.files, this.interaction, exchanges);
    return sent.map(({ data, files }) => TestResponse.of(200, { type: 4, data } as InteractionResponse, [...files], this.interaction).withRuntime(mock, platform, []));
  }

  static of(status: number, body: InteractionResponse | undefined, files: RecordedFile[] = [], interaction?: Interaction): TestResponse {
    return new TestResponse(status, body, files, interaction);
  }

  /** The interaction response type (4 message, 5 deferred, 7 update, 9 modal, ...). */
  get type(): number | undefined {
    return this.body?.type;
  }

  get data(): Json | undefined {
    return (this.body as { data?: Json } | undefined)?.data;
  }

  get flags(): number {
    return (this.data?.flags as number | undefined) ?? 0;
  }

  get isEphemeral(): boolean {
    return (this.flags & MessageFlags.Ephemeral) !== 0;
  }

  get components(): Json[] {
    return (this.data?.components as Json[] | undefined) ?? [];
  }

  /** Every component in the tree, depth first: rows, buttons, accessories, Label inputs, ... */
  get allComponents(): Json[] {
    const out: Json[] = [];
    const walk = (c: Json) => {
      out.push(c);
      for (const child of (c.components as Json[] | undefined) ?? []) walk(child);
      if (c.accessory) walk(c.accessory as Json);
      if (c.component) walk(c.component as Json);
    };
    this.components.forEach(walk);
    return out;
  }

  /** The message's text: its `content`, or every Text Display in order, joined by newlines. */
  get text(): string | undefined {
    const content = this.data?.content;
    // A View's message has empty content.
    if (typeof content === "string" && content) return content;
    const texts = this.allComponents.filter((c) => c.type === ComponentType.Text).map((c) => c.content as string);
    return texts.length > 0 ? texts.join("\n") : undefined;
  }

  /** A click on the button with this label or `custom_id`, on the message this response shows. */
  click(labelOrId: string): ComponentBuilder {
    const buttons = this.allComponents.filter((c) => c.type === ComponentType.Button);
    const button = buttons.find((c) => c.custom_id === labelOrId) ?? buttons.find((c) => c.label === labelOrId);
    if (!button || typeof button.custom_id !== "string") {
      throw new Error(`No clickable button "${labelOrId}"; buttons: ${buttons.map((b) => String(b.label ?? b.custom_id ?? b.url)).join(", ") || "none"}`);
    }
    if (button.disabled) throw new Error(`Button "${labelOrId}" is disabled`);
    return component(button.custom_id).onMessage(this.#message());
  }

  /**
   * Choosing `values` in the select with this `custom_id` or placeholder: strings, or for a user,
   * role, mentionable or channel select the entities (`{ id: "2", username: "bob" }`) or just their ids.
   */
  select(idOrPlaceholder: string, values: readonly Chosen[]): ComponentBuilder {
    const selects = this.allComponents.filter((c) => SELECT_TYPES.includes(c.type as number));
    const select = selects.find((c) => c.custom_id === idOrPlaceholder) ?? selects.find((c) => c.placeholder === idOrPlaceholder);
    if (!select) throw new Error(`No select "${idOrPlaceholder}"; selects: ${selects.map((s) => String(s.custom_id)).join(", ") || "none"}`);
    return component(select.custom_id as string)
      .values(values, select.type as number)
      .onMessage(this.#message());
  }

  /**
   * Submitting the modal this response opens, with values by input name. As from Discord, every
   * input is sent: one left out of `values` has what the modal prefills, or is empty. Selected ids
   * are resolved to a plain user, role or channel; `.users(name, [..])` and `.roles(..)` say more.
   */
  submit(values: Record<string, SubmittedValue> = {}): ModalSubmitBuilder {
    if (this.type !== 9) throw new Error(`submit() needs a modal response (type 9), this is type ${String(this.type)}`);
    const inputs = new Map(this.allComponents.flatMap((c) => (typeof c.custom_id === "string" ? [[inputName(c.custom_id), c]] : [])));
    for (const name in values) if (!inputs.has(name)) throw new Error(`The modal has no input "${name}"; inputs: ${[...inputs.keys()].join(", ")}`);
    const builder = modalSubmit(this.data!.custom_id as string);
    for (const [name, input] of inputs) builder.input(input, values[name]);
    const message = (this.interaction as { message?: Json } | undefined)?.message;
    return message ? builder.onMessage(message) : builder;
  }

  #message(): Json {
    return asSource(shownBy(this.body, this.interaction) ?? {});
  }

  /** The component with this `custom_id`, if any. */
  component(customId: string): Json | undefined {
    return this.allComponents.find((c) => c.custom_id === customId);
  }
}

/** A Webhook Event body as Discord sends it (`type` 1), or its PING (`webhookPing()`). */
export function webhookEvent(type: string, data: unknown, timestamp = new Date().toISOString()): Record<string, unknown> {
  return { version: 1, application_id: "1052322265397739523", type: 1, event: { type, timestamp, data } };
}

export function webhookPing(): Record<string, unknown> {
  return { version: 1, application_id: "1052322265397739523", type: 0 };
}

export interface EventResult {
  status: number;
  /** REST requests the Event Handler made. */
  requests: RecordedRequest[];
}

/** Delivers a signed Webhook Event to the App's events path and runs its handler. */
export async function sendEvent<E extends Env>(app: App<E>, body: unknown, options: AnswerOptions<E> & { path?: string } = {}): Promise<EventResult> {
  const { key, handle, ...rest } = await setup(app, options);
  const request = await key.request(JSON.stringify(body), { url: `https://bot.test${options.path ?? "/events"}` });
  const { status } = await handleInteraction(app, request, handle);
  return { status, requests: await requestsAfter(rest) };
}

/**
 * Runs `fn` as `app.run` does, and its Background Work, with the Transport and Bot Data of a test:
 * hand it the function your `scheduled` handler or timer runs. A failure rejects.
 */
export async function runApp<E extends Env, T>(
  app: App<E>,
  fn: (c: EventContext<E>) => MaybePromise<T>,
  options: AnswerOptions<E> = {},
): Promise<{ result: T; requests: RecordedRequest[] }> {
  const { handle, ...rest } = await setup(app, options);
  const result = await runWork(app, handle, fn);
  return { result, requests: await requestsAfter(rest) };
}

/** Runs the Background Work, and returns every REST request sent by then. */
async function requestsAfter({ mock, platform, exchanges }: Runtime): Promise<RecordedRequest[]> {
  if (platform instanceof TestPlatform) await platform.runBackground();
  return mock?.requests ?? exchanges.map(({ request }) => request);
}

interface Runtime {
  /** Set unless the test passed its own Transport. */
  mock: MockTransport | undefined;
  platform: Platform | undefined;
  exchanges: readonly Exchange[];
}
