// The Default Server as a process, for lifetime.test.ts: `vite build` bundles it, Node and Bun run it.
import { App, command } from "composurejs";
import { serve } from "../../src/server.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (reply: string, before: (c: { waitUntil(work: Promise<unknown>): void }) => unknown) => async (c: { waitUntil(work: Promise<unknown>): void }) => {
  await before(c);
  return reply;
};

const app = new App({ autoDefer: false })
  .command(command({ name: "slow", description: "Answers after 600 ms", handler: text("answered", () => sleep(600)) }))
  .command(command({ name: "work", description: "600 ms of Background Work", handler: text("working", (c) => c.waitUntil(sleep(600).then(() => console.log("work finished")))) }))
  .command(command({ name: "stuck", description: "Background Work that outlives the grace period", handler: text("stuck", (c) => c.waitUntil(sleep(60_000))) }));

const server = await serve(app, { hostname: "127.0.0.1", shutdownGrace: 1500 });
console.log(`listening ${server.url}`);
