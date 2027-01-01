#!/usr/bin/env node
// The `composure` executable.
import { main } from "./cli.ts";
import { clackUi } from "./ui.ts";

const status = await main(process.argv.slice(2), {
  env: process.env,
  ui: clackUi({ interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY) }),
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
// The App ran in this process, and what it opened (a database, a timer) would keep it alive. Exiting
// drops writes still queued for a pipe, so those go out first.
await Promise.all([process.stdout, process.stderr].map(flushed));
process.exit(status);

/** Resolves once everything written to `stream` so far is out, or its reader is gone. */
function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((done) => {
    stream.once("error", () => done());
    stream.write("", () => done());
  });
}
