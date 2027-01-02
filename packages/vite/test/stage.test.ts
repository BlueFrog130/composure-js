import { expect, test } from "vitest";
import { StageError, withinLimit } from "../src/stage.ts";
import { tunnelFor } from "../src/tunnel.ts";

test("a stage that throws at once fails at once, and leaves nothing behind to fail later", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const failure = await withinLimit("tunnel", 50, "connection", () => {
      throw new Error("no ngrok token");
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StageError);
    expect(failure).toMatchObject({ stage: "tunnel", message: "no ngrok token" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("a custom tunnel function that throws at once fails the tunnel stage", async () => {
  const setup = tunnelFor(() => {
    throw new Error("no ngrok token");
  })!;
  await expect(setup.open({ port: 5173, root: ".", info: () => {}, warn: () => {} })).rejects.toMatchObject({ stage: "tunnel", message: "no ngrok token" });
});
