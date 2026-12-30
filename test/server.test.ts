import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, test, vi } from "vitest";
import { createPlugin } from "../server.ts";
import type { RunCli } from "../src/server/commands.ts";
import type { ServerMessage } from "../src/shared/protocol.ts";
import { fakeProvider } from "./fake-session.ts";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const clean of cleanups.splice(0)) await clean();
});

const threads = [
  { id: "thr_pm", title: "Project Manager" },
  { id: "thr_k1", title: "Kernel Coordinator" },
  { id: "thr_k2", title: "Kernel Coordinator 2" },
].map((thread) => ({ ...makeThreadResponse(thread), hasPendingInteraction: false }));

async function setup(settings: Record<string, unknown> = {}) {
  const provider = fakeProvider();
  const done = vi.fn(async () => ({ ok: true }));
  const decisions = vi.fn(async (): Promise<unknown> => Promise.reject(new Error("no such plugin")));
  const spawn = vi.fn(async (args: { projectId: string; title?: string }) => ({
    ...makeThreadResponse({ id: "thr_new", title: args.title ?? null, projectId: args.projectId }),
    hasPendingInteraction: false,
  }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "audio",
    settings: { openaiApiKey: "sk-secret", xaiApiKey: "xai-secret", ...settings },
    sdk: {
      threads: {
        list: async ({ archived }: { archived?: boolean }) => (archived ? [] : threads),
        get: async ({ threadId }: { threadId: string }) => threads.find(({ id }) => id === threadId),
        output: async () => ({ output: "All green." }),
        send: done,
        archive: done,
        spawn,
      },
      projects: {
        list: async () => [{ id: "proj_docs", name: "Docs Site" }],
        get: async ({ projectId }: { projectId: string }) => ({ id: projectId, name: "Docs Site" }),
      },
      plugins: { callRpc: decisions },
    } as never,
  });
  const cli = vi.fn<RunCli>(async () => ({ output: "ok", code: 0 }));
  createPlugin(provider.connect, cli)(bb);
  cleanups.push(() => harness.lifecycle.dispose());

  async function call(view = { threadId: null as string | null, projectId: null }) {
    const before = provider.sessions.length;
    const socket = await harness.behavior.experimental_openWebSocket("/voice");
    const messages = () =>
      socket.sent.filter((data) => typeof data === "string").map((data) => JSON.parse(data) as ServerMessage);
    const audio = () => socket.sent.filter((data) => typeof data !== "string");
    const tell = (message: unknown) => socket.receive(JSON.stringify(message));
    await tell({ type: "start", view });
    const next = async <T extends ServerMessage["type"]>(type: T, count = 1) => {
      await vi.waitFor(() => expect(messages().filter((m) => m.type === type).length).toBeGreaterThanOrEqual(count));
      return messages().filter((m) => m.type === type)[count - 1] as Extract<ServerMessage, { type: T }>;
    };
    const started = async (index = before) => {
      await vi.waitFor(() => expect(provider.sessions[index]).toBeDefined());
      const session = provider.sessions[index]!;
      session.push({ type: "session_start", sessionId: "s" });
      return session;
    };
    return { socket, messages, audio, tell, next, started };
  }
  return { harness, provider, done, decisions, spawn, cli, call };
}

const toolCall = (name: string, args: Record<string, unknown>, id = "c1") => ({
  type: "tool_call" as const,
  blocking: false,
  call: { type: "toolCall" as const, id, name, arguments: args as never },
});

const answer = (session: { named(name: string): unknown[][] }, index = 0) =>
  (session.named("respond")[index]?.[1] as { content: Array<{ text: string }> }).content[0]!.text;

test.each(["openai", "xai"])("lets %s hang up after saying goodbye", async (provider) => {
  const { call } = await setup({ provider });
  const page = await call();
  const session = await page.started();
  await page.next("ready");
  expect(session.context.tools.map(({ name }) => name)).toContain("end_conversation");
  expect(session.context.instructions).toContain("You are DoubbleV");
  expect(session.context.instructions).toContain(provider === "xai" ? "call end_conversation" : "delegate");
  expect(session.backendInstructions).toContain("call end_conversation");

  session.push(toolCall("end_conversation", {}));
  await vi.waitFor(() => expect(answer(session)).toContain("goodbye"));
  expect(session.named("close")).toHaveLength(0);
  session.push({ type: "response_done", itemId: "bye", interrupted: false, usage: {} as never });
  expect(await page.next("ended")).toMatchObject({ reason: "user", cost: 0.01 });
  expect(session.named("close")).toHaveLength(1);
});

test("hangs up even if the provider never finishes the goodbye", async () => {
  const { call } = await setup();
  const page = await call();
  const session = await page.started();
  await page.next("ready");
  vi.useFakeTimers();
  session.push(toolCall("end_conversation", {}));
  await vi.advanceTimersByTimeAsync(8000);
  expect(await page.next("ended")).toMatchObject({ reason: "user" });
});

test("shows a thread by its spoken name, and the page confirms", async () => {
  const { call } = await setup();
  const page = await call();
  const session = await page.started();
  expect(session.apiKey).toBe("sk-secret");
  expect(session.context.tools.map(({ name }) => name)).toContain("show_thread");
  await page.next("ready");

  session.push(toolCall("show_thread", { thread: "the project manager thread" }));
  const ui = await page.next("ui");
  expect(ui.command).toEqual({ kind: "thread", threadId: "thr_pm" });
  expect(session.named("respond")).toHaveLength(0);
  await page.tell({ type: "ui_result", id: ui.id, ok: true });
  await vi.waitFor(() => expect(answer(session)).toContain("Project Manager"));
  expect((await page.next("action")).label).toBe("Opened Project Manager");
  expect(JSON.stringify(page.messages())).not.toContain("sk-secret");
});

test("asks instead of guessing when two titles fit, and archives only a clear match", async () => {
  const { call, done } = await setup();
  const page = await call({ threadId: "thr_k1", projectId: null });
  const session = await page.started();
  session.push(toolCall("archive_thread", { thread: "coordinator" }));
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(1));
  expect(answer(session)).toMatch(/More than one thread/);
  session.push(toolCall("archive_thread", { thread: "nonexistent zebra" }, "c2"));
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(2));
  expect(done).not.toHaveBeenCalled();
  session.push(toolCall("archive_thread", { thread: "current" }, "c3"));
  await vi.waitFor(() => expect(done).toHaveBeenCalledWith({ threadId: "thr_k1" }));
});

test("runs tool calls in the order asked, even when the first takes longer", async () => {
  const { call, done } = await setup();
  const page = await call();
  const session = await page.started();
  const tell = (id: string, message: string) =>
    toolCall("tell_thread", { thread: "project manager", message }, id);
  // Linking the mentioned thread makes the first call look threads up once more.
  session.push(tell("c1", "Compare it with the [[Kernel Coordinator 2]] thread."), tell("c2", "Never mind."));
  await page.tell({ type: "ui_result", id: (await page.next("ui")).id, ok: true });
  await page.tell({ type: "ui_result", id: (await page.next("ui", 2)).id, ok: true });
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(2));
  const texts = done.mock.calls.map((args) => JSON.stringify(args));
  expect(texts[0]).toContain("Compare it with");
  expect(texts[1]).toContain("Never mind.");
  expect(session.named("respond").map(([id]) => id)).toEqual(["c1", "c2"]);
});

test("skips a call the provider withdraws before its turn", async () => {
  const { call, done } = await setup();
  const page = await call();
  const session = await page.started();
  session.push(toolCall("show_thread", { thread: "project manager" }, "c1"));
  const ui = await page.next("ui");
  session.push(toolCall("tell_thread", { thread: "project manager", message: "Go." }, "c2"));
  session.push({ type: "tool_call_cancelled", callId: "c2" });
  session.push(toolCall("tell_thread", { thread: "project manager", message: "Stop." }, "c3"));
  await page.tell({ type: "ui_result", id: ui.id, ok: true });
  await page.tell({ type: "ui_result", id: (await page.next("ui", 2)).id, ok: true });
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(2));
  expect(done).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(done.mock.calls[0])).toContain("Stop.");
  expect(session.named("respond").map(([id]) => id)).toEqual(["c1", "c3"]);
});

test("sends a message, then announces when that thread finishes, once", async () => {
  const { call, done, harness } = await setup();
  const page = await call();
  const session = await page.started();
  session.push(toolCall("tell_thread", { thread: "project manager", message: "Run the tests." }));
  await vi.waitFor(() => expect(done).toHaveBeenCalled());
  expect(done.mock.calls[0]).toMatchObject([
    { threadId: "thr_pm", mode: "auto", input: [{ type: "text", text: "Run the tests." }] },
  ]);
  const ui = await page.next("ui");
  await page.tell({ type: "ui_result", id: ui.id, ok: true });
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(1));
  const idle = (id: string) =>
    harness.behavior.emitThreadEvent("thread.idle", {
      thread: threads.find((thread) => thread.id === id)!,
      lastAssistantText: "42 tests pass.",
    });
  await idle("thr_k1");
  await idle("thr_pm");
  await idle("thr_pm");
  expect(session.named("inject")).toHaveLength(1);
  expect(session.named("inject")[0]).toEqual([expect.stringContaining("42 tests pass."), "when_idle"]);
});

test("holds news back while the user speaks, and lets Grok paraphrase it", async () => {
  const { call, harness } = await setup({ provider: "xai" });
  const page = await call({ threadId: "thr_pm", projectId: null });
  const session = await page.started();
  await page.next("ready");
  session.push(toolCall("tell_thread", { thread: "current", message: "Go." }));
  const ui = await page.next("ui");
  await page.tell({ type: "ui_result", id: ui.id, ok: true });
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(1));
  vi.useFakeTimers();
  session.push({ type: "input_transcript", itemId: "u1", text: "Um, please", final: false });
  await vi.advanceTimersByTimeAsync(10);
  await harness.behavior.emitThreadEvent("thread.idle", { thread: threads[0]!, lastAssistantText: "42 tests pass." });
  await vi.advanceTimersByTimeAsync(2000);
  session.push({ type: "input_transcript", itemId: "u1", text: "Um, please ask it to", final: false });
  await vi.advanceTimersByTimeAsync(2000);
  expect(session.named("sendText")).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1500);
  expect(session.named("sendText")).toEqual([[expect.stringContaining("42 tests pass.")]]);
  expect(session.named("inject")).toHaveLength(0);
});

test("reads decision cards, and falls back to bb's own pending questions", async () => {
  const { call, decisions } = await setup();
  const page = await call({ threadId: "thr_k1", projectId: null });
  const session = await page.started();
  session.push(toolCall("list_decisions", {}));
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(1));
  expect(answer(session)).toBe("Nothing waits for the user.");

  const item = { kind: "question", text: "Public or private?", options: ["Public", "Private"], recommended: "Public" };
  decisions.mockImplementation(async () => ({
    failed: [],
    questions: [],
    approvals: [],
    cards: [
      { threadId: "thr_pm", title: "Project Manager", summary: "The code needs a home.", items: [{ ...item, state: "open" }] },
      { threadId: "thr_k1", title: "Kernel Coordinator", summary: "Done.", items: [{ ...item, state: "answered" }] },
    ],
  }));
  session.push(toolCall("list_decisions", { thread: "project manager" }, "c2"));
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(2));
  expect(answer(session, 1)).toContain("Question: Public or private? Options: Public; Private. Recommended: Public.");
  session.push(toolCall("list_decisions", { thread: "current" }, "c3"));
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(3));
  expect(answer(session, 2)).toMatch(/^Nothing in this thread/);
});

test("the orb mirrors a thread's own pictures, and nothing without the Decisions plugin", async () => {
  const { harness, decisions } = await setup();
  const cover = () => harness.behavior.callRpc("cover", { threadId: "thr_k1" });
  expect(await cover()).toBeNull();

  const pictures = ["readme", "hand", "user", "repo", "shown", "agent"].map((from) => ({ hash: `of-${from}`, from }));
  decisions.mockImplementation(async () => ({
    picturePath: "/covers?hash=",
    covers: [{ threadId: "thr_k1", hue: 210, pictures }],
  }));
  expect(await cover()).toEqual({
    hue: 210,
    pictures: ["/covers?hash=of-hand", "/covers?hash=of-user", "/covers?hash=of-shown"],
  });
  expect(decisions).toHaveBeenLastCalledWith(
    expect.objectContaining({ pluginId: "decisions", method: "listCovers", input: { threadIds: ["thr_k1"] } }),
  );
  decisions.mockImplementation(async () => ({ picturePath: "/covers?hash=", covers: [] }));
  expect(await cover()).toBeNull();
});

test("runs bb commands at once, on what is on screen", async () => {
  const { call, cli } = await setup();
  const page = await call({ threadId: "thr_k1", projectId: null });
  const session = await page.started();
  const run = async (command: string, count: number) => {
    session.push(toolCall("bb_command", { command }, `c${count}`));
    await vi.waitFor(() => expect(session.named("respond")).toHaveLength(count));
    return answer(session, count - 1);
  };
  expect(await run('bb thread update current --title "Lars\'s notes"', 1)).toBe("Done.\nok");
  expect(cli).toHaveBeenLastCalledWith(["thread", "update", "thr_k1", "--title", "Lars's notes"]);
  expect((await page.next("action")).label).toBe("Ran bb thread update thr_k1 --title Lars's notes");

  cli.mockResolvedValueOnce({ output: "error: unknown option", code: 1 });
  expect(await run("thread pin --nope", 2)).toContain("exit code 1");
  expect((await page.next("action", 2)).ok).toBe(false);

  const before = cli.mock.calls.length;
  expect(await run("automation list --project zebra", 3)).toMatch(/No project matches/);
  expect(await run("plugin token audio", 4)).toMatch(/credential/);
  expect(cli).toHaveBeenCalledTimes(before);
});

test("reports a slow command when it ends", async () => {
  const { call, cli } = await setup();
  const page = await call();
  const session = await page.started();
  await page.next("ready");
  let finish: (result: Awaited<ReturnType<RunCli>>) => void = () => {};
  cli.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  vi.useFakeTimers();
  session.push(toolCall("bb_command", { command: "updates apply" }));
  await vi.advanceTimersByTimeAsync(16_000);
  expect(answer(session)).toMatch(/still running/);
  finish({ output: "2 updated", code: 0 });
  await vi.advanceTimersByTimeAsync(100);
  expect(session.named("inject")).toEqual([[expect.stringContaining("2 updated"), "when_idle"]]);
});

test("relays audio both ways, drops silence, and paces bursts", async () => {
  const { call } = await setup();
  const page = await call();
  const frame = new Uint8Array(1920).fill(1);
  await page.socket.receive(frame);
  const session = await page.started();
  await page.next("ready");
  expect(session.named("appendAudio")).toHaveLength(0);
  for (let i = 0; i < 100; i += 1) await page.socket.receive(frame);
  const sent = session.named("appendAudio").length;
  expect(sent).toBeGreaterThan(20);
  expect(sent).toBeLessThan(40);

  const format = { encoding: "pcm16" as const, sampleRate: 24000, channels: 1 as const };
  const chunk = (data: Uint8Array) => ({ type: "output_audio" as const, itemId: "a1", chunk: { data, format, timestamp: 0 } });
  session.push(chunk(new Uint8Array(100)), chunk(frame), { type: "input_speech_start" });
  await page.next("flush");
  expect(page.audio()).toHaveLength(1);
  expect((await page.next("item")).itemId).toBe("a1");
  await page.tell({ type: "heard", itemId: "a1", heardMs: 12.4 });
  expect(session.named("interrupt")).toHaveLength(0);
});

test("sends the pauses within a reply along, and not the silence after it", async () => {
  const { call } = await setup();
  const page = await call();
  const session = await page.started();
  await page.next("ready");
  const format = { encoding: "pcm16" as const, sampleRate: 24000, channels: 1 as const };
  const piece = (value: number) => ({
    type: "output_audio" as const,
    itemId: "a1",
    chunk: { data: new Uint8Array(4800).fill(value), format, timestamp: 0 },
  });
  const pause = Array.from({ length: 9 }, () => piece(0));
  session.push(piece(0), piece(1), piece(0), piece(0), piece(2), ...pause, piece(3));
  await vi.waitFor(() => expect(page.audio().at(-1)?.[0]).toBe(3));
  expect(page.audio().map((data) => data[0])).toEqual([1, 0, 0, 2, 0, 0, 0, 0, 0, 3]);
  expect(page.messages().filter(({ type }) => type === "item")).toHaveLength(2);
});

test("tells a provider that truncates on the client what was heard", async () => {
  const { call } = await setup({ provider: "xai" });
  const page = await call();
  const session = await page.started();
  await page.next("ready");
  expect(session.apiKey).toBe("xai-secret");
  expect(session.context.voice).toBe("eve");
  await page.tell({ type: "heard", itemId: "a1", heardMs: 12.4 });
  expect(session.named("interrupt")).toEqual([[{ itemId: "a1", heardMs: 12 }]]);
});

test("a second device takes over and continues from memory", async () => {
  const { call, harness } = await setup();
  const first = await call();
  const one = await first.started();
  one.push(
    { type: "input_transcript", itemId: "u0", text: "Look at it,", final: false },
    toolCall("look_at_screen", {}),
    { type: "input_transcript", itemId: "u0", text: "Look at it, please.", final: true },
    { type: "input_transcript", itemId: "u1", text: "My code", final: true },
    { type: "input_transcript", itemId: "u1", text: "My code name is Falcon.", final: true },
    { type: "output_transcript", itemId: "a1", text: "Got it.", final: true },
  );
  await first.next("transcript", 5);
  const second = await call();
  expect((await first.next("ended")).reason).toBe("replaced");
  const two = await second.started();
  expect(two.context.history!.map(({ content }) => (typeof content === "string" ? content : (content[0] as { text: string }).text))).toEqual([
    "Look at it,",
    "please.",
    "My code name is Falcon.",
    "Got it.",
  ]);
  await second.next("ready");
  await harness.behavior.callRpc("forget", null);
  await second.tell({ type: "stop" });
  expect((await second.next("ended")).cost).toBe(0.01);
  const third = await call();
  expect((await third.started()).context.history).toEqual([]);
});

test("reconnects when the provider drops a running session", async () => {
  const { call } = await setup();
  const page = await call();
  const one = await page.started(0);
  await page.next("ready");
  one.drop();
  await page.next("reconnecting");
  await vi.waitFor(async () => void (await page.started(1)), { timeout: 3000 });
  await page.next("ready", 2);
  expect(page.messages().some(({ type }) => type === "ended")).toBe(false);
});

test("explains a missing key and a refused one", async () => {
  const missing = await setup({ provider: "meta" });
  const page = await missing.call();
  expect(await page.next("ended")).toMatchObject({ needsSettings: true, message: expect.stringContaining("Meta") });
  expect(missing.provider.sessions).toHaveLength(0);

  const { call, provider } = await setup();
  const refused = await call();
  await vi.waitFor(() => expect(provider.sessions).toHaveLength(1));
  const refuse = (session: number) => {
    provider.sessions[session]!.push({ type: "error", error: "Incorrect API key", fatal: true });
    provider.sessions[session]!.drop();
  };
  refuse(0);
  await vi.waitFor(() => expect(provider.sessions).toHaveLength(2), { timeout: 3000 });
  refuse(1);
  expect((await refused.next("ended")).message).toBe("Incorrect API key");
  expect(provider.sessions).toHaveLength(2);
});

test("connects again when the first connection is dropped", async () => {
  const { call, provider } = await setup();
  const page = await call();
  await vi.waitFor(() => expect(provider.sessions).toHaveLength(1));
  provider.sessions[0]!.push({ type: "error", error: "socket error", fatal: true });
  provider.sessions[0]!.drop();
  await vi.waitFor(async () => void (await page.started(1)), { timeout: 3000 });
  await page.next("ready");
  expect(page.messages().some(({ type }) => type === "ended" || type === "reconnecting")).toBe(false);
});

test("hangs up after silence", async () => {
  const { call } = await setup();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const page = await call();
  await page.started();
  await page.next("ready");
  vi.advanceTimersByTime(5 * 60_000 + 15_000);
  expect((await page.next("ended")).reason).toBe("idle");
});

test("lists a provider's voices, and speaks with the chosen one", async () => {
  const { call, harness } = await setup();
  const listed = (await harness.behavior.callRpc("voices", { provider: "openai" })) as {
    chosen: string;
    voices: Array<{ id: string }>;
  };
  expect(listed.chosen).toBe("marin");
  const other = listed.voices.find(({ id }) => id !== "marin")!.id;
  await harness.behavior.callRpc("setVoice", { provider: "openai", voice: other });
  await expect(harness.behavior.callRpc("setVoice", { provider: "openai", voice: "eve" })).rejects.toThrow();
  const session = await (await call()).started();
  expect(session.context.voice).toBe(other);
  expect(await harness.behavior.callRpc("voices", { provider: "xai" })).toMatchObject({ chosen: "eve" });
});

test("plays a voice sample, pays for it once, and keeps only a whole one", async () => {
  const { harness, provider } = await setup();
  const ask = (voice: string, id = "xai") =>
    harness.behavior.fetchHttp("POST", "/sample", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: id, voice }),
    });
  expect((await ask("eve", "nobody")).status).toBe(400);
  expect((await ask("marin")).status).toBe(404);
  const missing = await ask("jade", "meta");
  expect(missing.status).toBe(409);
  expect(((await missing.json()) as { message: string }).message).toContain("Meta");
  expect(provider.sessions).toHaveLength(0);

  const format = { encoding: "pcm16" as const, sampleRate: 24000, channels: 1 as const };
  const audio = { type: "output_audio" as const, itemId: "a", chunk: { data: new Uint8Array([1, 2]), format, timestamp: 0 } };
  const speak = async (index: number) => {
    const response = ask("eve");
    await vi.waitFor(() => expect(provider.sessions[index]).toBeDefined());
    provider.sessions[index]!.push({ type: "session_start", sessionId: "s" }, audio);
    return new Uint8Array(await (await Promise.all([response, finish(index)]))[0].arrayBuffer());
  };
  const finish = async (index: number) => {
    const session = provider.sessions[index]!;
    if (index === 0) session.drop();
    else session.push({ type: "response_done", responseId: "r" } as never);
  };
  expect([...(await speak(0))]).toEqual([1, 2]);
  expect([...(await speak(1))]).toEqual([1, 2]);
  expect([...new Uint8Array(await (await ask("eve")).arrayBuffer())]).toEqual([1, 2]);
  expect(provider.sessions).toHaveLength(2);
  await vi.waitFor(async () =>
    expect(await harness.behavior.callRpc("spending", null)).toMatchObject({
      today: { cost: 0.02 },
      providers: [{ name: "Grok Voice", cost: 0.02 }],
    }),
  );

  const failing = ask("rex");
  await vi.waitFor(() => expect(provider.sessions).toHaveLength(3));
  provider.sessions[2]!.push({ type: "error", error: "Incorrect API key", fatal: true });
  provider.sessions[2]!.drop();
  const failed = await failing;
  expect(failed.status).toBe(502);
  expect(await failed.json()).toEqual({ message: "Incorrect API key" });
});

test("tells the page what the call costs, and books it at the end", async () => {
  const { call, harness } = await setup();
  const page = await call();
  await page.started();
  expect(await page.next("spend")).toMatchObject({ perMinute: 0.05 });
  await page.tell({ type: "stop" });
  await page.next("ended");
  await vi.waitFor(async () =>
    expect(await harness.behavior.callRpc("spending", null)).toMatchObject({ today: { cost: 0.01 } }),
  );
});

test("gives Grok the names it may hear, and nobody else", async () => {
  const grok = await (await (await setup({ provider: "xai" })).call()).started();
  expect(grok.context.vocabulary).toEqual(["Docs Site", "Project Manager", "Kernel Coordinator", "Kernel Coordinator 2"]);
  const openai = await (await (await setup()).call()).started();
  expect(openai.context).not.toHaveProperty("vocabulary");
});

test("says how a thread stands when it opens", async () => {
  const { call, decisions } = await setup();
  const page = await call();
  const session = await page.started();
  const open = async (count: number) => {
    session.push(toolCall("show_thread", { thread: "project manager" }, `c${count}`));
    const ui = await page.next("ui", count);
    await page.tell({ type: "ui_result", id: ui.id, ok: true });
    await vi.waitFor(() => expect(session.named("respond")).toHaveLength(count));
    return answer(session, count - 1);
  };
  const quiet = await open(1);
  expect(quiet).toContain("All green.");
  expect(quiet).not.toContain("Waits for the user");
  decisions.mockResolvedValue({
    failed: [],
    questions: [],
    approvals: [{ threadId: "thr_pm", title: "Project Manager", detail: "Merge #7" }],
    cards: [],
  });
  expect(await open(2)).toContain("Waits for the user:\nApproval needed: Merge #7");
});

test("links threads that a message names, and leaves unclear names as text", async () => {
  const { call, done } = await setup();
  const page = await call();
  const session = await page.started();
  session.push(
    toolCall("tell_thread", {
      thread: "project manager",
      message: "Ask [[kernel coordinator 2]] and [[zebra]], please.",
    }),
  );
  await vi.waitFor(() => expect(done).toHaveBeenCalled());
  const projectId = threads[2]!.projectId;
  expect(done.mock.calls[0]).toMatchObject([
    {
      threadId: "thr_pm",
      input: [
        {
          text: "Ask @thread:thr_k2 and zebra, please.",
          mentions: [
            { start: 4, end: 18, resource: { kind: "thread", threadId: "thr_k2", projectId, label: "Kernel Coordinator 2" } },
          ],
        },
      ],
    },
  ]);
  const shown = await page.next("ui");
  await page.tell({ type: "ui_result", id: shown.id, ok: true });
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(1));
  expect(answer(session)).toContain("Not linked, because no single thread fits: zebra.");
  expect((await page.next("action")).label).toBe(
    "Told Project Manager: Ask Kernel Coordinator 2 and zebra, please.",
  );

  session.push(toolCall("dictate", { text: "See [[project manager]]." }, "c2"));
  expect((await page.next("ui", 2)).command).toEqual({
    kind: "insert",
    text: "See Project Manager.",
    parts: ["See ", { kind: "thread", threadId: "thr_pm", projectId: threads[0]!.projectId, label: "Project Manager" }, "."],
  });
});

test("starts a thread at once in the named project, links names, and stays on screen", async () => {
  const { call, spawn, harness } = await setup();
  const page = await call({ threadId: "thr_pm", projectId: null });
  const session = await page.started();
  session.push(toolCall("start_thread", { prompt: "Fix the bug [[kernel coordinator 2]] found.", project: "docs site" }));
  await vi.waitFor(() => expect(session.named("respond")).toHaveLength(1));
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(spawn.mock.calls[0]![0]).toMatchObject({
    projectId: "proj_docs",
    environment: { type: "project-default" },
    origin: "plugin",
    originPluginId: "audio",
    input: [{ type: "text", text: "Fix the bug @thread:thr_k2 found.", mentions: [{ resource: { threadId: "thr_k2" } }] }],
  });
  expect(spawn.mock.calls[0]![0]).not.toHaveProperty("title");
  expect(answer(session)).toContain("thr_new");
  expect(page.messages().filter((m) => m.type === "ui")).toHaveLength(0);
  expect((await page.next("action")).label).toBe(
    "Started a thread in Docs Site: Fix the bug Kernel Coordinator 2 found.",
  );
  await harness.behavior.emitThreadEvent("thread.idle", {
    thread: makeThreadResponse({ id: "thr_new", title: "Fix the bug" }),
    lastAssistantText: "Fixed.",
  });
  expect(session.named("inject")[0]).toEqual([expect.stringContaining("Fixed."), "when_idle"]);
});

test("starts a thread in the project on screen, and asks when there is none", async () => {
  const { call, spawn } = await setup();
  const page = await call({ threadId: null, projectId: "proj_docs" as never });
  const session = await page.started();
  session.push(toolCall("start_thread", { prompt: "Write the changelog.", title: "Changelog" }));
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
  expect(spawn.mock.calls[0]![0]).toMatchObject({ projectId: "proj_docs", title: "Changelog" });

  const other = await call();
  const quiet = await other.started(1);
  quiet.push(toolCall("start_thread", { prompt: "Write the changelog." }, "c2"));
  await vi.waitFor(() => expect(quiet.named("respond")).toHaveLength(1));
  expect(answer(quiet)).toMatch(/Ask the user which project/);
  quiet.push(toolCall("start_thread", { prompt: "Go.", project: "nonexistent zebra" }, "c3"));
  await vi.waitFor(() => expect(quiet.named("respond")).toHaveLength(2));
  expect(answer(quiet, 1)).toMatch(/No project matches/);
  expect(spawn).toHaveBeenCalledTimes(1);
});
