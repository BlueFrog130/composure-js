// What a user ends up seeing: Discord's documented rules for answers, edits and follow-ups, applied
// to what the App sends. Refuses what Discord refuses, so a wrong delivery shows as a missing message.
import type { App, Interaction } from "composurejs";
import { type Buildable, TestKey } from "composurejs/testing";

const V2 = 1 << 15;
const EPHEMERAL = 1 << 6;

interface Message {
  id: string;
  flags: number;
  content: string | null;
  components: Json[];
  loading: boolean;
}
type Json = Record<string, unknown>;

const key = await TestKey.generate();

export class FakeDiscord {
  /** `METHOD status` of every request after the answer, with the route's last segment. */
  readonly requests: string[] = [];
  readonly #messages = new Map<string, Message>();
  #original: string | undefined;
  #landsAt = Infinity;
  #modal: string | undefined;
  #nextId = 1;

  constructor(
    /** How long the HTTP answer takes to reach Discord, in ms; until then every webhook call is a 404. */
    readonly latency = 0,
  ) {}

  /** Sends `interaction` to the App, runs its Background Work, and describes what the user sees then. */
  async see(app: App, interaction: Interaction | Buildable, { waitUntil = true } = {}): Promise<string> {
    const payload = ("build" in interaction ? interaction.build() : interaction) as Interaction;
    const source = (payload as unknown as { message?: Json }).message;
    if (source) {
      this.#messages.set("source", { id: "source", flags: 0, content: "", ...source, components: source.components as Json[], loading: false } as Message);
    }
    const work: Promise<unknown>[] = [];
    const response = await app.fetch(await key.request(JSON.stringify(payload)), { DISCORD_PUBLIC_KEY: key.publicKey }, waitUntil ? { waitUntil: (p) => void work.push(p) } : {});
    if (response.status === 200) {
      const body = (await response.json()) as Json;
      const land = () => void this.#answer(body);
      if (this.latency) setTimeout(land, this.latency);
      else land();
    }
    while (work.length > 0) await Promise.all(work.splice(0));
    return this.shown;
  }

  get shown(): string {
    const all = [...this.#messages.values()].map((m) => `${m.flags & EPHEMERAL ? "private" : "public"}: ${m.loading ? "thinking..." : textOf(m)}`);
    return [...all, ...(this.#modal ? [`modal: ${this.#modal}`] : [])].join(" | ");
  }

  /** The App's Transport. */
  readonly fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const type = request.headers.get("content-type") ?? "";
    const body = (type.includes("json") ? await request.json() : type.includes("multipart") ? JSON.parse((await request.formData()).get("payload_json") as string) : {}) as Json;
    const [status, result] = this.#handle(request.method, path, body);
    this.requests.push(`${request.method} ${path.split("/").at(-1)} ${status}`);
    return new Response(status === 204 ? null : JSON.stringify(result), { status, headers: { "content-type": "application/json" } });
  };

  #handle(method: string, path: string, body: Json): [number, unknown] {
    if (path.endsWith("/callback")) return this.#answer(body) ? [204, undefined] : [400, { code: 50035, message: "Invalid Form Body" }];
    if (this.#landsAt > Date.now()) return [404, { code: 10015, message: "Unknown Webhook" }];
    const original = this.#original === undefined ? undefined : this.#messages.get(this.#original);
    if (method === "POST") {
      // "this endpoint will function as Edit Original Interaction Response": the flag is ignored.
      if (original?.loading) return this.#edit(original, body);
      const message = this.#create(body);
      return message ? [200, message] : [400, { code: 50006, message: "Cannot send an empty message" }];
    }
    const message = path.endsWith("/@original") ? original : this.#messages.get(path.split("/").at(-1)!);
    if (!message) return [404, { code: 10008, message: "Unknown Message" }];
    if (method === "DELETE") return (this.#messages.delete(message.id), [204, undefined]);
    return this.#edit(message, body);
  }

  /** The first answer, over HTTP or the callback endpoint. False when Discord refuses it. */
  #answer({ type, data = {} }: Json & { data?: Json }): boolean {
    const source = this.#messages.get("source");
    switch (type) {
      case 4: {
        this.#original = this.#create(data)?.id;
        if (this.#original === undefined) return false;
        break;
      }
      case 5: {
        const message = { id: `m${this.#nextId++}`, flags: (data.flags as number | undefined) ?? 0, content: null, components: [], loading: true };
        this.#messages.set(message.id, message);
        this.#original = message.id;
        break;
      }
      case 6:
      case 7:
        if (!source) return false;
        this.#original = "source";
        if (type === 7 && this.#edit(source, data)[0] !== 200) return false;
        break;
      case 12:
        this.#modal = "Activity";
        break;
      case 9:
        this.#modal = data.title as string;
        break;
      default:
        return false;
    }
    this.#landsAt = Date.now();
    return true;
  }

  #create(body: Json): Message | undefined {
    const message: Message = { id: `m${this.#nextId++}`, flags: 0, content: null, components: [], loading: false };
    const [status] = this.#edit(message, body, EPHEMERAL | V2);
    if (status !== 200) return undefined;
    this.#messages.set(message.id, message);
    return message;
  }

  /** `settable`: an edit can only turn Components V2 on. */
  #edit(message: Message, body: Json, settable = V2): [number, unknown] {
    const refused = (why: string): [number, unknown] => [400, { code: 50035, message: why }];
    const flags = message.flags | (((body.flags as number | undefined) ?? 0) & settable);
    const content = "content" in body ? (body.content as string | null) : message.content;
    const components = (body.components as Json[] | undefined) ?? message.components;
    if (flags & V2 ? content : content && [...content].length > 2000) return refused("content");
    if (!content && components.length === 0) return refused("empty message");
    if (!(flags & V2) && components.some((c) => c.type !== 1)) return refused("components need IS_COMPONENTS_V2");
    Object.assign(message, { flags, content, components, loading: false });
    return [200, message];
  }
}

function textOf(message: Message): string {
  const walk = (c: Json): string[] => [
    ...(typeof c.content === "string" ? [c.content] : []),
    ...(typeof c.label === "string" ? [`[${c.label}]`] : []),
    ...((c.components as Json[] | undefined) ?? []).flatMap(walk),
  ];
  return [message.content, ...message.components.flatMap(walk)].filter(Boolean).join(" ");
}

/**
 * Outlasts every timer shorter than `ms`, even on a machine so busy that they all run late: Node may
 * then run timers out of order, but it runs all that are due before the next immediate.
 */
export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await new Promise((resolve) => setImmediate(resolve));
}
