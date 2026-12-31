import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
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

const threads = [
  { id: "thr_l1", title: "Harbor worker" },
  { id: "thr_harbor", title: "Harbor Coordinator" },
  { id: "thr_moss", title: "Moss Coordinator" },
].map((thread) => ({ ...makeThreadResponse(thread), hasPendingInteraction: false }));

async function setup(all: unknown[] = [TEAL, KEY, MERGE], showsCards = true, device?: string, holdMs = 5000) {
  const provider = fakeProvider();
  const send = vi.fn(async (_message: unknown) => ({ ok: true }));
  const given = new Map<string, { answerId: string; entryId: string; sendsAt: number }>();
  let answers = 0;
  const rpc = vi.fn(async ({ method, input }: { method: string; input: Record<string, unknown> }) => {
    switch (method) {
      case "listQueue": {
        const gone = [...given.values()].map(({ entryId }) => entryId);
        return {
          entries: all.filter((one) => !gone.includes((one as { id: string }).id)),
          held: [...given.values()].filter(({ sendsAt }) => sendsAt > Date.now()),
        };
      }
      case "answerQueue": {
        answers += 1;
        const answer = { answerId: `answer_${answers}`, entryId: input.entryId as string, sendsAt: Date.now() + holdMs };
        given.set(answer.answerId, answer);
        return { ok: true, ...answer };
      }
      case "undoAnswer":
        return given.delete(input.answerId as string) ? { ok: true } : { ok: false, reason: "It is already out." };
      default:
        throw new Error("no such method");
    }
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "audio",
    settings: { openaiApiKey: "sk-secret" },
    sdk: {
      plugins: { callRpc: rpc },
      threads: {
        list: async () => threads,
        get: async ({ threadId }: { threadId: string }) => threads.find(({ id }) => id === threadId),
        send,
      },
    } as never,
  });
  createPlugin(provider.connect, async () => ({ output: "", code: 0 }))(bb);
  cleanups.push(() => harness.lifecycle.dispose());
  const socket = await harness.behavior.experimental_openWebSocket("/voice");
  const messages = () =>
    socket.sent.filter((data) => typeof data === "string").map((data) => JSON.parse(data) as ServerMessage);
  const tell = (message: unknown) => socket.receive(JSON.stringify(message));
  await tell({ type: "start", view: { threadId: null, projectId: null }, showsCards, device });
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
  const sent = () =>
    send.mock.calls.map(([message]) => {
      const { threadId, input } = message as { threadId: string; input: Array<{ text: string }> };
      return [threadId, input[0]!.text];
    });
  return { session, use, tell, last, sentAnswers, sent, send, rpc, all };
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
  expect(answered.text).toContain("Answered [q1]: Teal, to Harbor. Next: [k1] Cedar needs a key");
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

const APP = entry("card:thr_fern:1", "loose", "Fern", { text: "Update the app in TestFlight", devices: ["iphone", "ipad"] });
const CARPLAY = entry("c1", "loose", "Quill", { text: "Try the call in the car", devices: ["car"] });
const BUILD = entry("b1", "loose", "Moss", { text: "Look at the build", devices: ["mac"] });

test("counts and goes through only what is for the device of the talk", async () => {
  const { use, tell, last, session } = await setup([APP, TEAL, BUILD, CARPLAY, MERGE], true, "car");
  expect(session.context.instructions).toContain("on this device: car.");
  expect(session.context.instructions).not.toContain("counts as for this device too");
  const list = await use("list_decisions");
  expect(list.text).toContain("3 things wait for the user on this device");
  expect(list.text).not.toMatch(/Fern|Moss|TestFlight|other device/);
  expect(last("subject")).toMatchObject({ subject: { entryId: "q1" } });
  expect((await use("list_decisions", { thread: "" })).text).not.toContain("Fern");

  const answered = await use("answer_decision", { decision: "current", action: "answer", choice: "Teal" });
  expect(answered.text).toContain("Next: [c1] Quill");
  expect((await use("open_decision", { decision: "next" })).text).toContain("[r1] Lantern");
  const unknown = await use("open_decision", { decision: "TestFlight" });
  expect(unknown.isError).toBe(true);
  expect(unknown.text).not.toContain("Fern");
  await tell({ type: "answered", entryId: "r1", label: "Merge", isUndone: false });
  await vi.waitFor(() => expect(session.named("inject")).toHaveLength(1));
  expect(session.named("inject")[0]![0]).toContain("Next: [c1] Quill");
});

test("on the iPhone also goes through what is for the car", async () => {
  const { use, session } = await setup([BUILD, CARPLAY, MERGE], true, "iphone");
  expect(session.context.instructions).toContain("What is for the Apple Watch or the car counts as for this device too.");
  const list = await use("list_decisions");
  expect(list.text).toContain("2 things wait for the user on this device");
  expect(list.text).toContain("[c1] Quill");
  expect(list.text).not.toMatch(/Moss|only on/);
  expect((await use("answer_decision", { decision: "c1", action: "done" })).text).toContain("Next: [r1] Lantern");
  const others = await use("list_decisions", { where: "other_devices" });
  expect(others.text).toContain("1 thing waits for the user on other devices");
  expect(others.text).toContain("only on: Mac.");
});

test("goes through what is for other devices only when asked, and then comes back", async () => {
  const { use, last, sentAnswers, session } = await setup([APP, BUILD, MERGE], true, "watch");
  const list = session.context.tools.find(({ name }) => name === "list_decisions");
  expect(JSON.stringify(list)).toContain("other_devices");
  const others = await use("list_decisions", { where: "other_devices" });
  expect(others.text).toContain("2 things wait for the user on other devices");
  expect(others.text).toContain("only on: iPhone, iPad.");
  expect(others.text).not.toContain("Lantern");
  expect(last("subject")).toMatchObject({ subject: { entryId: APP.id } });

  const done = await use("answer_decision", { decision: "current", action: "done" });
  expect(sentAnswers()).toEqual([{ entryId: APP.id, holdSeconds: 5, action: "done" }]);
  expect(done.text).toContain("Next: [b1] Moss");
  expect((await use("open_decision", { decision: "next" })).text).toBe("Nothing else waits for the user on other devices.");
  expect((await use("answer_decision", { decision: "b1", action: "done" })).text).toContain(
    "Nothing else waits for the user on other devices.",
  );
  expect((await use("list_decisions")).text).toContain("1 thing waits for the user on this device");

  await use("take_back_answer");
  expect((await use("open_decision", { decision: "b1" })).text).toContain("only on: Mac.");
  expect((await use("open_decision", { decision: "next" })).text).toContain("[r1] Lantern");
});

test("does not offer another device's entry in place of one that is gone", async () => {
  const HERE = entry("card:thr_fern:0", "loose", "Fern", { threadId: "thr_fern", text: "Read the notes" });
  const { use, all } = await setup([HERE, { ...APP, threadId: "thr_fern" }], true, "mac");
  await use("list_decisions");
  all.shift();
  const late = await use("answer_decision", { decision: HERE.id, action: "done" });
  expect(late.isError).toBe(true);
  expect(late.text).toContain("Nothing waits for the user on this device.");
  expect(late.text).not.toContain("TestFlight");
});

test.each([undefined, null, "fridge", 7])("leaves nothing out when the device is %s", async (device) => {
  const { use, session } = await setup([APP, BUILD, MERGE], true, device as string | undefined);
  expect((await use("list_decisions")).text).toContain("3 things wait for the user, the most urgent first");
  expect(session.context.instructions).not.toContain("# Other devices");
  expect(JSON.stringify(session.context.tools)).not.toContain("other_devices");
});

test.each(["by voice", "on the screen"])("comes back to this device after an answer %s to something for it", async (how) => {
  const { use, tell, session, all } = await setup([APP, BUILD, TEAL, MERGE], true, "car");
  await use("list_decisions", { where: "other_devices" });
  if (how === "by voice") {
    const answered = await use("answer_decision", { decision: "q1", action: "answer", choice: "Teal" });
    expect(answered.text).toContain("Next: [r1] Lantern");
  } else {
    all.splice(all.indexOf(TEAL), 1);
    await tell({ type: "answered", entryId: "q1", label: "Teal", isUndone: false });
    await vi.waitFor(() => expect(session.named("inject")).toHaveLength(1));
    expect(session.named("inject")[0]![0]).toContain("Next: [r1] Lantern");
  }
});

const ORB = entry("l1", "loose", "Harbor", {
  text: "On your iPhone, tap the orb:\n\nit has to ripple",
  quote: "> On your iPhone, tap the orb:\n>\n> it has to ripple",
});
const ORB_QUOTED = "> On your iPhone, tap the orb:\n>\n> it has to ripple";

test("passes on what the user says with a check-off or a hand-back in the same call", async () => {
  const HOSE = entry("l2", "loose", "Moss", { text: "Try the hose", quote: "> Try the hose" });
  const PLAIN = entry("l3", "loose", "Fern", { text: "Read the notes", quote: "> Read the notes" });
  const { use, last, sentAnswers, sent, session } = await setup([ORB, HOSE, PLAIN]);
  expect(session.context.instructions).toContain("put that into the text of the same call");
  await use("list_decisions");
  const done = await use("answer_decision", { decision: "l1", action: "done", text: " It's perfect. " });
  expect(done.text).toMatch(/^Answered \[l1\]: Done: It's perfect\., to Harbor\. Next: \[l2\]/);
  expect(last("answer")).toMatchObject({ entryId: "l1", label: "Done: It's perfect.", to: "Harbor" });
  await use("answer_decision", { decision: "l2", action: "handBack", text: "I have no hose." });
  await use("answer_decision", { decision: "l3", action: "done" });
  expect(sentAnswers()).toEqual([
    { entryId: "l1", holdSeconds: 5, action: "done", text: "It's perfect." },
    { entryId: "l2", holdSeconds: 5, action: "handBack", text: "I have no hose." },
    { entryId: "l3", holdSeconds: 5, action: "done" },
  ]);
  // The plugin sends them along with the answer.
  expect(sent()).toEqual([]);
});

test("says so when words do not go along with an answer", async () => {
  const OLD = entry("l4", "loose", "Moss", { text: "Try the hose" });
  const { use, sentAnswers, sent } = await setup([OLD, TEAL, MERGE], true, undefined, 0);
  const old = await use("answer_decision", { decision: "l4", action: "done", text: "It leaks." });
  expect(old.text).toContain('did not go along. If it says more than the answer does, send it: tell_thread with about "l4".');
  // Without the quote, as an older Decisions plugin has none.
  await use("tell_thread", { about: "l4", message: "It leaks." });
  expect(sent()).toEqual([["thr_l4", "It leaks."]]);
  const teal = await use("answer_decision", { decision: "q1", action: "answer", choice: "Teal", text: "teal" });
  expect(teal.text).not.toContain("did not go along");
  const run = await use("answer_decision", { decision: "r1", action: "run", text: "But only on main" });
  expect(run.text).toContain('about "r1"');
  expect(sentAnswers().map(({ text }) => text)).toEqual([undefined, undefined, undefined]);
});

test("quotes the thing that the user comments on, and leaves it open", async () => {
  const STEP = { ...MERGE, text: "Merge [PR 212](https://a.b/212)", quote: "> Merge [PR 212](https://a.b/212)" };
  const { use, last, sent, send, session } = await setup([STEP, ORB]);
  const tool = session.context.tools.find(({ name }) => name === "tell_thread")!;
  expect(tool.parameters).toMatchObject({ required: ["message"], properties: { about: { type: "string" } } });
  await use("list_decisions");
  const told = await use("tell_thread", { about: "[r1]", message: "What does [[Moss]] say to it?" });
  expect(told).toEqual({ isError: false, text: 'Sent, to "Lantern worker" (thr_r1): What does Moss Coordinator say to it?' });
  expect(sent()).toEqual([["thr_r1", "> Merge [PR 212](https://a.b/212)\n\nWhat does @thread:thr_moss say to it?"]]);
  const { mentions } = (send.mock.calls[0]![0] as { input: Array<{ mentions: Array<{ start: number }> }> }).input[0]!;
  expect(sent()[0]![1]!.slice(mentions[0]!.start)).toMatch(/^@thread:thr_moss/);
  expect(last("action")).toMatchObject({ label: "Told Lantern worker: What does Moss Coordinator say to it?" });
  // The talk stays where it is.
  expect(last("subject")).toMatchObject({ subject: { entryId: "r1" } });
  expect(last("ui")).toBeUndefined();
  expect((await use("open_decision", { decision: "current" })).text).toContain("[r1] Lantern");
});

test("quotes what was settled earlier in the talk, by voice or on the screen", async () => {
  const { use, tell, sent, session, all } = await setup([ORB, TEAL, MERGE], true, undefined, 0);
  await use("list_decisions");
  await use("answer_decision", { decision: "current", action: "done" });
  // "current" is the next one by now.
  const current = await use("tell_thread", { about: "current", message: "It's perfect." });
  expect(current.isError).toBe(true);
  expect(current.text).toContain("Settled, the last one first:\n[l1] Harbor: On your iPhone");
  await use("tell_thread", { about: "l1", thread: "Harbor", message: "It's perfect." });
  expect(sent()).toEqual([["thr_l1", `${ORB_QUOTED}\n\nIt's perfect.`]]);

  all.splice(all.indexOf(TEAL), 1);
  await tell({ type: "answered", entryId: "q1", label: "Pine", isUndone: false });
  await vi.waitFor(() => expect(session.named("inject")).toHaveLength(1));
  expect(session.named("inject")[0]![0]).toContain("That one, [q1], is settled.");
  await use("tell_thread", { about: "q1", message: "A dark one." });
  expect(sent()).toHaveLength(2);
});

test("sends nothing about an id it does not know, or to another thread than the thing's own", async () => {
  const { use, sent } = await setup([ORB, MERGE]);
  const unknown = await use("tell_thread", { about: "card:thr_other:1", message: "Fine." });
  expect(unknown.isError).toBe(true);
  expect(unknown.text).toContain('has the id "card:thr_other:1"');
  expect(unknown.text).toContain("[l1] Harbor");
  const other = await use("tell_thread", { about: "l1", thread: "Moss", message: "Fine." });
  expect(other.isError).toBe(true);
  expect(other.text).toContain('is from "Harbor worker", not from "Moss"');
  expect((await use("tell_thread", { about: "l1", message: " " })).isError).toBe(true);
  expect(sent()).toEqual([]);
});

test("holds a message about an answer that can be taken back, and drops it with that", async () => {
  const { use, sent } = await setup([ORB, MERGE], true, undefined, 600);
  await use("answer_decision", { decision: "l1", action: "done" });
  const told = await use("tell_thread", { about: "l1", message: "It's perfect." });
  expect(told.text).toContain("Goes out right after the answer, unless that is taken back");
  expect(told.text).not.toContain("On your iPhone");
  expect((await use("take_back_answer")).isError).toBe(false);
  await use("answer_decision", { decision: "r1", action: "run" });
  await use("tell_thread", { about: "r1", message: "Only on main." });
  await use("tell_thread", { about: "r1", message: "And tell me." });
  expect(sent()).toEqual([]);
  await vi.waitFor(() => expect(sent()).toHaveLength(2), { timeout: 5000 });
  expect(sent()).toEqual([
    ["thr_r1", "Only on main."],
    ["thr_r1", "And tell me."],
  ]);
});

test("keeps the order of messages to a thread when the first one waits for an answer", async () => {
  const { use, tell, last, sent, rpc } = await setup([ORB], true, undefined, 600);
  await use("answer_decision", { decision: "l1", action: "done" });
  await use("tell_thread", { about: "l1", message: "Make it blue." });
  // The answer is out by now, but the message that waited for it is not.
  await vi.waitFor(async () => {
    const list = (await rpc({ method: "listQueue", input: {} })) as { held: unknown[] };
    expect(list.held).toEqual([]);
  });
  const correction = await use("tell_thread", { about: "l1", message: "No, green." });
  expect(correction.text).toContain("Goes out right after the message before it");
  const plain = use("tell_thread", { thread: "thr_l1", message: "Thanks." });
  await vi.waitFor(() => expect(last("ui")).toBeDefined());
  await tell({ type: "ui_result", id: last("ui")!.id, ok: true });
  await plain;
  expect(sent()).toEqual([]);
  await vi.waitFor(() => expect(sent()).toHaveLength(3), { timeout: 5000 });
  expect(sent().map(([, text]) => text!.split("\n").at(-1))).toEqual(["Make it blue.", "No, green.", "Thanks."]);
  // With nothing waiting any more, the next one goes at once.
  await use("tell_thread", { about: "l1", message: "Great." });
  expect(sent()).toHaveLength(4);
});

test("tells the user when a held message could not be sent", async () => {
  const { use, send, session } = await setup([ORB], true, undefined, 600);
  send.mockRejectedValueOnce(new Error("The thread is gone."));
  await use("answer_decision", { decision: "l1", action: "done" });
  await use("tell_thread", { about: "l1", message: "It's perfect." });
  await vi.waitFor(() => expect(session.named("inject")).toHaveLength(1), { timeout: 5000 });
  expect(session.named("inject")[0]![0]).toMatch(/did not go out: Error: The thread is gone\..*It's perfect\./);
});
