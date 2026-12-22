import { expect, test } from "vitest";
import { bbCli, commandGroups, printsCredential, resolveNames, splitCommand } from "../src/server/commands.ts";

test("splits a command line without a shell", () => {
  expect(splitCommand(`bb thread tell thr_1 "It's \\"done\\"; rm -rf $HOME" --mode 'a b' ""`)).toEqual([
    "thread",
    "tell",
    "thr_1",
    `It's "done"; rm -rf $HOME`,
    "--mode",
    "a b",
    "",
  ]);
  expect(() => splitCommand("thread tell thr_1 it's done")).toThrow(/unclosed/);
});

test("turns what is on screen and project names into ids", async () => {
  const screen = {
    threadId: "thr_1",
    projectId: "proj_1",
    findProject: async (name: string) => (name === "docs" ? "proj_docs" : undefined),
  };
  const resolve = (line: string, on = screen) => resolveNames(splitCommand(line), on).then((args) => args.join(" "));
  expect(await resolve("thread pin --self")).toBe("thread pin thr_1");
  expect(await resolve("thread spawn --project current --prompt x")).toBe("thread spawn --project proj_1 --prompt x");
  expect(await resolve("automation list --project docs")).toBe("automation list --project proj_docs");
  expect(await resolve("automation list --project proj_9")).toBe("automation list --project proj_9");
  await expect(resolve("automation list --project zebra")).rejects.toThrow(/No project/);
  await expect(resolve("thread pin current", { ...screen, threadId: null as never })).rejects.toThrow(/on screen/);
});

test("keeps credentials from the voice, but not their help", () => {
  expect(printsCredential(["access", "--json", "pair"])).toBe(true);
  expect(printsCredential(["access", "pair", "--help"])).toBe(false);
  expect(printsCredential(["access", "list"])).toBe(false);
});

test("lists the groups of bb and of its plugins", async () => {
  const text = await commandGroups(async ([first]) => ({
    code: 0,
    output:
      first === "--help"
        ? "Usage: bb\n\nCommands:\n  status  Show context\n  thread  Manage threads\n\nQuick start:\n  bb status"
        : "audio@0.1.0  running\ngit@1  running\n  command: bb git — Read git status",
  }));
  expect(text).toContain("thread  Manage threads");
  expect(text).toContain("git — Read git status");
  expect(text).not.toContain("Quick start");
});

test("runs the CLI of the bb it lives in and reports its exit code", async () => {
  const before = process.env.BB_CLI;
  process.env.BB_CLI = new URL("fake-cli.mjs", import.meta.url).pathname;
  try {
    expect(await bbCli("http://bb.test")(["a b", "$HOME"])).toEqual({
      output: 'http://bb.test ["a b","$HOME"]',
      code: 3,
    });
  } finally {
    if (before === undefined) delete process.env.BB_CLI;
    else process.env.BB_CLI = before;
  }
});
