import { defineProject } from "vitest/config";

// Without the `@composurejs/source` condition, unlike the other packages: the CLI loads the bot's
// Vite config and App through Node, as it does for a bot, and Node cannot run our sources (Vitest
// hands the condition on to it). So these tests use the built packages: `pnpm build` first.
export default defineProject({
  test: { name: "cli" },
});
