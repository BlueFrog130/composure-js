import { PermissionFlagsBits } from "discord-api-types/v10";
import { expect, test } from "vitest";
import { Permission } from "composurejs";

test("every permission flag has the bit Discord gives it", () => {
  for (const [name, flag] of Object.entries(Permission)) expect(flag, name).toBe((PermissionFlagsBits as Record<string, bigint>)[name]);
});
