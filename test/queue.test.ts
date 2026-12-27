import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, test, vi } from "vitest";
import { createPlugin } from "../server.ts";
import type { ServerMessage } from "../src/shared/protocol.ts";
import { fakeProvider } from "./fake-session.ts";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean();
});

const entry = (id: string, kind: string, name: string, fields: Record<string, unknown> = {}) => ({
  id,
  kind,
  threadId: `thr_${id}`,
  projectId: "proj_1",
  projectName: "Web shop",
  title: `${name} worker`,
  coordinator: { threadId: `thr_${name.toLowerCase()}`, title: `${name} Coordinator` },
  since: 0,
  text: `${name} text`,
  short: null,
  detail: null,
  options: [],
  recommended: null,
  multiSelect: false,
  allowsText: false,
  waiting: 0,
  questions: null,
  source: { type: "thread" },
  ...fields,
});
const option = (label: string) => ({ value: label.toLowerCase(), label, description: null, image: null });

const TEAL = entry("q1", "question", "Harbor", {
  text: "Which teal should the dark theme use?",
  options: [option("Lagoon"), option("Teal"), option("Pine")],
  recommended: "teal",
  allowsText: true,
  waiting: 3,
});
const KEY = entry("k1", "secret", "Cedar", { text: "Key for the payment tests" });
const MERGE = entry("r1", "ready", "Lantern", { short: "Merge #212" });

async function setup(all: unknown[] = [TEAL, KEY, MERGE], showsCards = true) {
  const provider = fakeProvider();
  const held = new Map<string, string>();
  const rpc = vi.fn(async ({ method, input }: { method: string; input: Record<string, unknown> }) => {
    switch (method) {
      case "listQueue": {
        const gone = [...held.values()];
        return { entries: all.filter((one) => !gone.includes((one as { id: string }).id)) };
      }
      case "answerQueue": {
        const answerId = `answer_${held.size + 1}`;
        held.set(answerId, input.entryId as string);
        return { ok: true, answerId, sendsAt: Date.now() + 5000 };
      }
      case "undoAnswer":
        return held.delete(input.answerId as string) ? { ok: true } : { ok: false, reason: "It is already out." };
      default:
        throw new Error("no such method");
    }
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "audio",
    settings: { openaiApiKey: "sk-secret" },
    sdk: { plugins: { callRpc: rpc } } as never,
  });
  createPlugin(provider.connect, async () => ({ output: "", code: 0 }))(bb);
  cleanups.push(() => harness.lifecycle.dispose());
  const socket = await harness.behavior.experimental_openWebSocket("/voice");
  const messages = () =>
    socket.sent.filter((data) => typeof data === "string").map((data) => JSON.parse(data) as ServerMessage);
  const tell = (message: unknown) => socket.receive(JSON.stringify(message));
  await tell({ type: "start", view: { threadId: null, projectId: null }, showsCards });
  await vi.waitFor(() => expect(provider.sessions[0]).toBeDefined());
  const session = provider.sessions[0]!;
  session.push({ type: "session_start", sessionId: "s" });
  await vi.waitFor(() => expect(messages().some(({ type }) => type === "ready")).toBe(true));
  let calls = 0;
  const use = async (name: string, args: Record<string, unknown> = {}) => {
    calls += 1;
    const id = `c${calls}`;
    session.push({ type: "tool_call", blocking: false, call: { type: "toolCall", id, name, arguments: args as never } });
    await vi.waitFor(() => expect(session.named("respond")).toHaveLength(calls));
    const [, result] = session.named("respond")[calls - 1] as [string, { content: Array<{ text: string }>; isError: boolean }];
    return { text: result.content[0]!.text, isError: result.isError };
  };
  const last = <T extends ServerMessage["type"]>(type: T) =>
    messages().findLast((message) => message.type === type) as Extract<ServerMessage, { type: T }> | undefined;
  const sentAnswers = () =>
    rpc.mock.calls.filter(([{ method }]) => method === "answerQueue").map(([{ input }]) => input);
  return { session, use, tell, last, sentAnswers, all };
}

test("goes through what waits, and gives answers that can be taken back", async () => {
  const { use, last, sentAnswers, session } = await setup();
  expect(session.context.instructions).toContain("Never take a key");
  const list = await use("list_decisions");
  expect(list.text).toContain("3 things wait for the user");
  expect(list.text).toContain("[q1] Harbor asks: Which teal should the dark theme use?");
  expect(list.text).toContain("Suggested: Teal.");
  expect(list.text).toContain("3 workers wait for it.");
  expect(last("subject")).toMatchObject({ subject: { threadId: "thr_q1", entryId: "q1" } });

  const answered = await use("answer_decision", { decision: "current", action: "answer", choice: "teal" });
  expect(sentAnswers()).toEqual([{ entryId: "q1", holdSeconds: 5, action: "answer", values: ["teal"] }]);
  expect(answered.text).toContain("Answered: Teal, to Harbor. Next: [k1] Cedar needs a key");
  expect(last("answer")).toMatchObject({ id: "answer_1", entryId: "q1", label: "Teal", to: "Harbor" });
  expect(last("answer")!.undoMs).toBeGreaterThan(4000);
  expect(last("subject")).toMatchObject({ subject: { entryId: "k1" } });
  expect(last("action")).toMatchObject({ label: "Teal, to Harbor", ok: true });

  expect((await use("take_back_answer")).isError).toBe(false);
  expect(last("answer_undone")).toEqual({ type: "answer_undone", id: "answer_1" });
  expect(last("subject")).toMatchObject({ subject: { entryId: "q1" } });
  expect((await use("take_back_answer")).isError).toBe(true);
});

test("never takes a key by voice, and shows where to enter it", async () => {
  const { use, last, sentAnswers, tell } = await setup([KEY, MERGE], false);
  const opening = use("open_decision", { decision: "k1" });
  await vi.waitFor(() => expect(last("ui")).toMatchObject({ command: { kind: "thread", threadId: "thr_k1" } }));
  await tell({ type: "ui_result", id: last("ui")!.id, ok: true });
  expect((await opening).text).toContain("never taken by voice");

  const opened = last("ui")!.id;
  const refusal = use("answer_decision", { decision: "k1", action: "answer", text: "hunter2" });
  await vi.waitFor(() => expect(last("ui")!.id).not.toBe(opened));
  await tell({ type: "ui_result", id: last("ui")!.id, ok: true });
  expect(await refusal).toMatchObject({ isError: true, text: expect.stringContaining("never taken by voice") });
  expect(sentAnswers()).toEqual([]);
  await use("answer_decision", { decision: "k1", action: "decline" });
  expect(sentAnswers()).toEqual([{ entryId: "k1", holdSeconds: 5, action: "decline" }]);
});

test("turns down what the entry does not offer", async () => {
  const several = entry("m1", "question", "Fern", { questions: [{}, {}] });
  const approval = entry("a1", "approval", "Quill", { options: [option("Allow"), option("Deny")] });
  const { use, sentAnswers } = await setup([TEAL, several, approval]);
  const text = async (args: Record<string, string>) => (await use("answer_decision", args)).text;
  expect(await text({ decision: "q1", action: "answer", choice: "Azure" })).toContain("Lagoon; Teal; Pine");
  expect(await text({ decision: "q1", action: "answer", choice: "Teal\nPine" })).toContain("Only one option");
  expect(await text({ decision: "q1", action: "run" })).toContain("Possible actions: answer");
  expect(await text({ decision: "m1", action: "answer", text: "Yes" })).toContain("on the screen");
  expect(await text({ decision: "a1", action: "allowAlways" })).toContain("Possible actions: allow, deny");
  expect(await text({ decision: "gone", action: "done" })).toContain("[q1] Harbor asks");
  expect(sentAnswers()).toEqual([]);
  await text({ decision: "q1", action: "answer", text: "A darker one." });
  await text({ decision: "a1", action: "deny" });
  expect(sentAnswers()).toEqual([
    { entryId: "q1", holdSeconds: 5, action: "answer", text: "A darker one." },
    { entryId: "a1", holdSeconds: 5, action: "deny" },
  ]);
});

test("goes on when the user answers, types or takes back on the screen", async () => {
  const { use, tell, last, session } = await setup([TEAL, MERGE]);
  await use("list_decisions");
  expect((await use("open_decision", { decision: "next" })).text).toContain("[r1] Lantern");
  await use("open_decision", { decision: "q1" });
  await tell({ type: "answered", entryId: "q1", label: "Pine", isUndone: false });
  await vi.waitFor(() => expect(session.named("inject")).toHaveLength(1));
  expect(session.named("inject")[0]![0]).toMatch(/answered on the screen themselves: Pine.*Next: \[r1\]/s);
  expect(last("subject")).toMatchObject({ subject: { entryId: "r1" } });

  await use("answer_decision", { decision: "current", action: "run" });
  expect(last("answer")).toMatchObject({ label: "Merge #212", to: "Lantern" });
  await tell({ type: "undo", answerId: last("answer")!.id });
  await vi.waitFor(() => expect(last("answer_undone")).toBeDefined());
  await tell({ type: "undo", answerId: "answer_9" });
  await vi.waitFor(() => expect(last("action")).toMatchObject({ label: "Not taken back: It is already out.", ok: false }));

  await tell({ type: "text", text: "What about the tests?" });
  await vi.waitFor(() => expect(session.named("sendText")).toEqual([["What about the tests?"]]));
  expect(last("transcript")).toMatchObject({ role: "user", text: "What about the tests?", final: true });
});

test("checks something off, also when its card was written anew meanwhile", async () => {
  const ICON = entry("card:thr_harbor:1", "loose", "Harbor", { text: "Look at the new icon" });
  const { use, sentAnswers, session, all } = await setup([ICON, MERGE]);
  expect(session.context.instructions).toContain('answer_decision with "done"');
  expect((await use("list_decisions")).text).toContain("Actions: done, handBack.");
  all[0] = { ...ICON, id: "card:thr_harbor:2", text: "Look at the icon and the table" };
  const late = await use("answer_decision", { decision: ICON.id, action: "done" });
  expect(late.isError).toBe(true);
  expect(late.text).toContain("[card:thr_harbor:2]");
  expect(late.text).not.toContain("[r1]");
  expect(sentAnswers()).toEqual([]);
  await use("answer_decision", { decision: "card:thr_harbor:2", action: "done" });
  expect(sentAnswers()).toEqual([{ entryId: "card:thr_harbor:2", holdSeconds: 5, action: "done" }]);
  expect((await use("open_decision", { decision: "Lantern" })).text).toContain("[r1] Lantern");
});
