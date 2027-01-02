/** A handler that cannot be hoisted; `pos` is the offset in the module. */
export class HandlerTransformError extends Error {
  override name = "HandlerTransformError";
  constructor(
    message: string,
    readonly pos: number,
  ) {
    super(message);
  }
}
