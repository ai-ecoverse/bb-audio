// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import {
  type NativeCall,
  nativeVoice,
  type NativeVoiceControls,
  type NativeVoiceServices,
  showInApp,
} from "../src/client/native-voice.ts";
import { VoiceClient } from "../src/client/voice-client.ts";
import type { ServerMessage } from "../src/shared/protocol.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const READY: ServerMessage = { type: "ready", provider: "Grok Voice", providerId: "xai", model: "m", voice: "v" };

function setup() {
  const sent: unknown[] = [];
  const socket = {
    readyState: WebSocket.CONNECTING as number,
    send: (data: unknown) => sent.push(typeof data === "string" ? JSON.parse(data) : data),
    close: vi.fn(),
    onopen: () => undefined,
    onmessage: (_event: { data: string }) => undefined,
  };
  const context = {
    currentTime: 0,
    resume: async () => undefined,
    close: async () => undefined,
    createGain: () => ({ connect: () => undefined }),
  };
  let speak: (pcm: ArrayBuffer, peak: number) => void = () => undefined;
  const voice = new VoiceClient({
    openAudioContext: () => context as unknown as AudioContext,
    openMicrophone: async (_context, _url, onBlock) => {
      speak = onBlock;
      onBlock(new ArrayBuffer(4), 0.5);
      return { setMuted: vi.fn(), close: vi.fn() };
    },
    openSocket: () => socket as unknown as WebSocket,
  });
  const app = {
    controls: null as NativeVoiceControls | null,
    call: null as NativeCall | null,
    setLevels: vi.fn(),
    attach(controls: NativeVoiceControls) {
      app.controls = controls;
      return () => (app.controls = null);
    },
    update: (call: NativeCall) => void (app.call = call),
  };
  const services: NativeVoiceServices = { voices: vi.fn(), setVoice: vi.fn(), openSettings: vi.fn() };
  const leave = showInApp(voice, app, services);
  const server = (message: ServerMessage) => socket.onmessage({ data: JSON.stringify(message) });
  const start = async (options?: { device?: "car" }) => {
    app.controls!.start(options);
    await vi.waitFor(() => expect(app.call?.state).toBe("connecting"));
    await vi.waitFor(() => expect(socket.onopen()).toBeUndefined());
    socket.readyState = WebSocket.OPEN;
    socket.onopen();
    server(READY);
  };
  const say = (sample: number) => speak(new Int16Array(960).fill(sample * 32768).buffer, Math.abs(sample));
  return { app, voice, sent, server, start, leave, say };
}

test("is there only in an app that shows the call itself", () => {
  expect(nativeVoice()).toBeNull();
  vi.stubGlobal("bb", { native: { toolbar: {} } });
  expect(nativeVoice()).toBeNull();
  const voice = { attach: vi.fn(), update: vi.fn() };
  vi.stubGlobal("bb", { native: { voice } });
  expect(nativeVoice()).toBe(voice);
});

test("tells an app how the call goes, and takes its commands", async () => {
  const { app, sent, server, start, leave } = setup();
  expect(app.call).toMatchObject({ state: "idle", lines: [], answers: [], spend: null });
  await start();
  expect(sent).toContainEqual({ type: "start", view: { threadId: null, projectId: null }, showsCards: true });
  expect(app.call).toMatchObject({ state: "listening", muted: false, provider: "Grok Voice" });
  await vi.waitFor(() => expect(app.setLevels).toHaveBeenCalled());
  expect(app.setLevels.mock.calls[0]).toEqual([{ input: 0.5, output: 0, wave: Array(32).fill(0) }]);

  server({ type: "spend", cost: 0.1, seconds: 60, perMinute: 0.05, weekBefore: 1.8 });
  server({ type: "subject", subject: { threadId: "thr_1", entryId: "q1" } });
  server({ type: "transcript", role: "user", itemId: "1", text: "Take Teal.", final: true });
  expect(app.call).toMatchObject({
    state: "thinking",
    subject: { threadId: "thr_1", entryId: "q1" },
    lines: [{ id: "user:1", role: "user", text: "Take Teal." }],
    spend: { cost: 0.1, seconds: 60, perMinute: 0.05, weekBefore: 1.8 },
  });
  expect(Math.abs(app.call!.spend!.at - Date.now())).toBeLessThan(1000);

  server({ type: "answer", id: "a1", entryId: "q1", label: "Teal", to: "Harbor", undoMs: 5000 });
  expect(app.call!.answers).toMatchObject([{ id: "a1", entryId: "q1", label: "Teal", to: "Harbor" }]);
  expect(Math.abs(app.call!.answers[0]!.undoUntil - Date.now() - 5000)).toBeLessThan(1000);
  app.controls!.undo("a1");
  expect(sent.at(-1)).toEqual({ type: "undo", answerId: "a1" });
  server({ type: "answer_undone", id: "a1" });
  expect(app.call!.answers).toEqual([]);

  expect(app.controls!.sendText("  ")).toBe(false);
  expect(app.controls!.sendText(" And the next? ")).toBe(true);
  expect(sent.at(-1)).toEqual({ type: "text", text: "And the next?" });
  app.controls!.noteAnswer("q2", "Merge", false);
  expect(sent.at(-1)).toEqual({ type: "answered", entryId: "q2", label: "Merge", isUndone: false });
  app.controls!.setMuted(true);
  expect(app.call).toMatchObject({ muted: true });
  app.controls!.hangUp();
  expect(sent.at(-1)).toEqual({ type: "stop" });
  expect(app.call).toMatchObject({ state: "idle", reason: null });
  leave();
  expect(app.controls).toBeNull();
});

test("gives an app the microphone's sound since the last time, unless it is muted", async () => {
  const { app, voice, start, say, leave } = setup();
  const next = async () => {
    app.setLevels.mockClear();
    await vi.waitFor(() => expect(app.setLevels).toHaveBeenCalled());
    return app.setLevels.mock.calls[0]![0];
  };
  expect(voice.takeWave()).toBeUndefined();
  await start();
  await next();
  say(-0.25);
  // Whoever only asks how loud it is takes nothing away.
  expect(voice.levels()).toEqual({ input: 0.25, output: 0 });
  expect(await next()).toEqual({ input: 0.25, output: 0, wave: Array(32).fill(-0.25) });
  expect(await next()).toEqual({ input: 0.25, output: 0, wave: Array(32).fill(0) });

  say(0.5);
  app.controls!.setMuted(true);
  say(0.5);
  const muted = await next();
  expect(muted).toEqual({ input: 0, output: 0 });
  expect(muted).not.toHaveProperty("wave");
  app.controls!.setMuted(false);
  expect(await next()).toEqual({ input: 0.5, output: 0, wave: Array(32).fill(0) });
  leave();
});

test("tells an ended call from a failed one", async () => {
  const { app, server, start } = setup();
  await start();
  server({ type: "ended", reason: "idle", cost: 0 });
  await vi.waitFor(() =>
    expect(app.call).toMatchObject({ state: "ended", reason: "Hung up after silence." }),
  );
  app.controls!.dismiss();
  expect(app.call).toMatchObject({ state: "idle", reason: null });
  await start();
  server({ type: "ended", reason: "error", message: "Add your key", needsSettings: true, cost: 0 });
  await vi.waitFor(() =>
    expect(app.call).toMatchObject({ state: "failed", reason: "Add your key", needsSettings: true }),
  );
});

test("passes on what the user talks on, for that call only", async () => {
  const { app, sent, start } = setup();
  const starts = () => sent.filter((message) => (message as { type?: string }).type === "start");
  await start({ device: "car" });
  expect(starts().at(-1)).toMatchObject({ device: "car", showsCards: true });
  app.controls!.hangUp();
  await start();
  expect(starts().at(-1)).not.toHaveProperty("device");
});
