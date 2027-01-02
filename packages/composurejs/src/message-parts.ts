// What a message takes besides its text and tags, used wherever one is rendered or sent.

const UPLOAD = Symbol.for("composurejs.upload");

/** A file sent with the message, created with {@link upload}. */
export interface Upload {
  readonly [UPLOAD]: true;
  /** The attachment's filename; `attachment://<name>` refers to it. */
  readonly name: string;
  readonly data: Blob | ArrayBuffer | Uint8Array | string;
  readonly contentType: string | undefined;
  /** Alt text. */
  readonly description: string | undefined;
}

/**
 * A file to send with the message. Pass it as `src` to `<File>`, `<Thumbnail>` or `<Item>`, which
 * attach it and point at `attachment://<name>` themselves. Names may use letters, digits, `_`, `-`, `.`.
 */
export function upload(name: string, data: Upload["data"], options: { contentType?: string; description?: string } = {}): Upload {
  return { [UPLOAD]: true, name, data, contentType: options.contentType, description: options.description };
}

export function isUpload(value: unknown): value is Upload {
  return typeof value === "object" && value !== null && UPLOAD in value;
}

/** `"👍"`, a custom emoji as `"<:name:id>"` / `"<a:name:id>"`, or its parts. */
export type Emoji = string | { id?: string; name?: string; animated?: boolean };

export interface AllowedMentions {
  /** Kinds of mention parsed from the text. Default `[]`: only `users` and `roles` listed here ping. */
  parse?: ("users" | "roles" | "everyone")[];
  /** Users that may be pinged (max 100); not with `parse: ["users"]`. */
  users?: string[];
  /** Roles that may be pinged (max 100); not with `parse: ["roles"]`. */
  roles?: string[];
  /** Ping the author of the replied-to message. */
  repliedUser?: boolean;
}
