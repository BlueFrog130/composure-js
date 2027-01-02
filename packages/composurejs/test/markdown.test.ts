import { ChannelType as Official } from "discord-api-types/v10";
import { describe, expect, test } from "vitest";
import { ChannelType, command, escapeMarkdown, mention, option, timestamp } from "composurejs";

test("mentions take an id or anything with one", () => {
  expect([mention.user("1"), mention.role({ id: "2" }), mention.channel({ id: "3" })]).toEqual(["<@1>", "<@&2>", "<#3>"]);
});

test("timestamps take dates, milliseconds and Discord's strings, in seconds", () => {
  expect(timestamp(new Date(1618953630999))).toBe("<t:1618953630>");
  expect(timestamp(1618953630000, "R")).toBe("<t:1618953630:R>");
  expect(timestamp("2021-04-20T21:20:30.000000+00:00", "F")).toBe("<t:1618953630:F>");
  expect(timestamp(-1500)).toBe("<t:-2>");
  expect(() => timestamp("soon")).toThrow("timestamp() needs a valid time");
});

describe("escapeMarkdown", () => {
  test.each([
    ["plain text, 2 - 1 > 0 #1!", "plain text, 2 - 1 > 0 #1!"],
    ["**b** _i_ ~~s~~ ||x|| `c`", "\\*\\*b\\*\\* \\_i\\_ \\~\\~s\\~\\~ \\|\\|x\\|\\| \\`c\\`"],
    ["a\\*b", "a\\\\\\*b"],
    ["# h\n  ## h\n-# small\n> q\n- a\n+ b\n1. c\n2) d", "\\# h\n  \\## h\n\\-# small\n\\> q\n\\- a\n\\+ b\n1\\. c\n2\\) d"],
    ["[text](https://evil.example)", "\\[text\\](https://evil.example)"],
    ["see https://x.example/a_b_c and __d__", "see https://x.example/a_b_c and \\_\\_d\\_\\_"],
    ["https://x.example/**b**", "https://x.example/\\*\\*b\\*\\*"],
    ["<@1> <:cat:2> <t:3:R>", "\\<@1> \\<:cat:2> \\<t:3:R>"],
  ])("%j", (text, escaped) => {
    expect(escapeMarkdown(text)).toBe(escaped);
  });

  test("stays fast on text made to be slow", () => {
    const start = performance.now();
    for (const text of [" ".repeat(4000) + "-", "1".repeat(4000) + ".", "-".repeat(4000), "http://".repeat(600), " \n".repeat(2000)]) escapeMarkdown(text);
    expect(performance.now() - start).toBeLessThan(200);
  });
});

test("ChannelType has Discord's numbers, and fits an Option's types", () => {
  const named = Official as unknown as Record<string, number>;
  for (const [name, value] of Object.entries(ChannelType)) expect([name, named[name]]).toEqual([name, value]);
  const definition = command({
    name: "x",
    description: "X",
    options: { channel: option.channel("Where", { types: [ChannelType.GuildText, ChannelType.GuildAnnouncement] }) },
    // Compared to a resolved channel's type, which narrows it.
    handler: (_c, { channel }) => (channel.type === ChannelType.PublicThread ? String(channel.thread_metadata?.archived) : "no thread"),
  }).definition() as { options: unknown[] };
  expect(definition.options[0]).toMatchObject({ channel_types: [0, 5] });
});
