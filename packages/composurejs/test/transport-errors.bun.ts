// Run by transport-errors.test.tsx with Bun: a follow-up to each API base in argv, its error logged.
import { createLogger } from "../src/log.ts";
import { InteractionClient } from "../src/rest/interaction.ts";

const [token, ...bases] = process.argv.slice(2);
const logger = createLogger({ format: "json" });
for (const apiBase of bases) {
  await new InteractionClient("1", "2", token!, { apiBase }).followup("hi").catch((error: unknown) => logger.info({ msg: "failed", error }));
}
