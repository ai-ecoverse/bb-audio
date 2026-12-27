// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Speaker, type SpeakerContext } from "../src/client/audio.ts";
import { VoiceClient } from "../src/client/voice-client.ts";
import type { ServerMessage } from "../src/shared/protocol.ts";

function fakeContext() {
  const sources: Array<{ onended: (() => void) | null; stopped: boolean; at: number }> = [];
  const context = {
    currentTime: 0,
    destination: {},
    resume: async () => undefined,
    close: vi.fn(async () => undefined),
    createBuffer: (_channels: number, length: number, rate: number) => ({
      duration: length / rate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: () => {
      const source = {
        onended: null as (() => void) | null,
        stopped: false,
        at: 0,
        connect: () => undefined,
        start(at: number) {
          source.at = at;
        },
        stop() {
          source.stopped = true;
        },
      };
      sources.push(source);
      return source;
    },
  };
  return { context, sources };
}

class FakeSocket {
  static readonly all: FakeSocket[] = [];
  readyState = WebSocket.CONNECTING as number;
  binaryType = "";
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: unknown) {
    this.sent.push(typeof data === "string" ? JSON.parse(data) : data);
  }
  close() {
    this.readyState = WebSocket.CLOSED;
  }
  open() {
    this.readyState = WebSocket.OPEN;
    this.onopen?.();
  }
  drop() {
    this.close();
    this.onclose?.();
  }
  server(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

beforeEach(() => {
  FakeSocket.all.length = 0;
});
afterEach(() => vi.useRealTimers());

function setup(openMicrophone?: () => Promise<never>) {
  const { context, sources } = fakeContext();
  const microphone = { setMuted: vi.fn(), close: vi.fn() };
  let speak: (pcm: ArrayBuffer, peak: number) => void = () => undefined;
  const client = new VoiceClient({
    openAudioContext: () => context as unknown as AudioContext,
    openMicrophone:
      openMicrophone ??
      (async (_context, _url, onBlock) => {
        speak = onBlock;
        return microphone;
      }),
    openSocket: (url) => new FakeSocket(url) as unknown as WebSocket,
  });
  const ready: ServerMessage = { type: "ready", provider: "P", providerId: "xai", model: "m", voice: "v" };
  const call = async () => {
    await client.start();
    const socket = FakeSocket.all.at(-1)!;
    socket.open();
    socket.server(ready);
    return socket;
  };
  return { client, context, sources, microphone, call, ready, speak: () => speak(new ArrayBuffer(4), 0.5) };
}

test("one button starts, mutes and unmutes; hanging up releases the microphone", async () => {
  const { client, microphone, context, speak } = setup();
  client.setView({ threadId: "thr_1", projectId: null });
  client.toggle();
  expect(client.state().phase).toBe("connecting");
  await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(1));
  const socket = FakeSocket.all[0]!;
  expect(socket.url).toMatch(/^ws:\/\/.*\/api\/v1\/plugins\/audio\/http\/voice$/);
  speak();
  expect(socket.sent).toEqual([]);
  socket.open();
  socket.server({ type: "ready", provider: "P", providerId: "xai", model: "m", voice: "v" });
  expect(client.state()).toMatchObject({ phase: "live", muted: false, provider: { id: "xai", name: "P" } });
  speak();
  expect(socket.sent[0]).toEqual({ type: "start", view: { threadId: "thr_1", projectId: null } });
  expect(socket.sent[1]).toBeInstanceOf(ArrayBuffer);

  client.toggle();
  expect(client.state().muted).toBe(true);
  expect(microphone.setMuted).toHaveBeenLastCalledWith(true);
  client.toggle();
  expect(microphone.setMuted).toHaveBeenLastCalledWith(false);

  client.stop();
  expect(socket.sent.at(-1)).toEqual({ type: "stop" });
  expect(microphone.close).toHaveBeenCalled();
  expect(context.close).toHaveBeenCalled();
  expect(client.state()).toMatchObject({ phase: "idle", notice: null });
});

test("runs commands in the page and reports the ones that fail", async () => {
  const { client, call } = setup();
  const socket = await call();
  const run = vi.fn();
  client.setUi({ run });
  const command = { kind: "thread", threadId: "thr_1" } as const;
  socket.server({ type: "ui", id: "1", command });
  expect(run).toHaveBeenCalledWith(command);
  expect(socket.sent.at(-1)).toEqual({ type: "ui_result", id: "1", ok: true });
  run.mockImplementation(() => {
    throw new Error("No message box is open.");
  });
  socket.server({ type: "ui", id: "2", command: { kind: "insert", text: "hi" } });
  expect(socket.sent.at(-1)).toEqual({ type: "ui_result", id: "2", ok: false, detail: "No message box is open." });
  client.stop();
});

test("joins agent deltas and replaces what the user is still saying", async () => {
  const { client, call } = setup();
  const socket = await call();
  const say = (role: "user" | "agent", text: string, final = false) =>
    socket.server({ type: "transcript", role, itemId: "1", text, final });
  say("user", "Show");
  say("user", "Show me");
  say("agent", "One ");
  say("agent", "moment");
  expect(client.state().lines.map(({ text }) => text)).toEqual(["Show me", "One moment"]);
  say("agent", "One moment.", true);
  expect(client.state().lines.map(({ text }) => text)).toEqual(["Show me", "One moment."]);
  client.stop();
});

test("reconnects after a dropped connection without asking for the microphone again", async () => {
  const { client, call, ready, microphone } = setup();
  const socket = await call();
  vi.useFakeTimers();
  socket.drop();
  expect(client.state().phase).toBe("reconnecting");
  vi.advanceTimersByTime(500);
  expect(FakeSocket.all).toHaveLength(2);
  FakeSocket.all[1]!.open();
  FakeSocket.all[1]!.server(ready);
  expect(client.state().phase).toBe("live");
  expect(microphone.close).not.toHaveBeenCalled();
  for (let i = 0; i < 6; i += 1) {
    FakeSocket.all.at(-1)!.drop();
    vi.advanceTimersByTime(60_000);
  }
  expect(client.state()).toMatchObject({ phase: "idle", notice: { settings: false } });
});

test("says why a conversation cannot start", async () => {
  const denied = setup(async () => {
    throw new DOMException("denied", "NotAllowedError");
  });
  await denied.client.start();
  expect(denied.client.state().notice?.text).toMatch(/not allowed to use the microphone/);

  const { client, call } = setup();
  const socket = await call();
  socket.server({ type: "ended", reason: "error", message: "Add your key", needsSettings: true, cost: 0 });
  await vi.waitFor(() => expect(client.state().notice).toEqual({ text: "Add your key", settings: true, failed: true }));
  client.dismiss();
  expect(client.state().notice).toBeNull();
});

test("knows whether an answer is on its way, and when a silent call ends", async () => {
  const { client, call } = setup();
  const socket = await call();
  vi.useFakeTimers();
  const heard = { type: "transcript", role: "user", itemId: "1", text: "What needs me?", final: true } as const;
  socket.server(heard);
  expect(client.state().thinking).toBe(true);
  vi.advanceTimersByTime(5000);
  expect(client.state().thinking).toBe(false);
  socket.server({ type: "working", isWorking: true });
  vi.advanceTimersByTime(20_000);
  expect(client.state().thinking).toBe(true);
  socket.server({ type: "working", isWorking: false });
  expect(client.state().thinking).toBe(false);
  socket.server({ type: "quiet", hangsUpInMs: 240_000 });
  expect(client.state().hangsUpAt).toBeCloseTo(performance.now() + 240_000, -2);
  socket.server({ type: "item", itemId: "2" });
  expect(client.state().hangsUpAt).toBeNull();
  client.stop();
});

const block = () => new Int16Array(2400).fill(16_384).buffer;

test("the speaker keeps more in reserve after a gap, and less again later", () => {
  const { context, sources } = fakeContext();
  const speaker = new Speaker(context as unknown as SpeakerContext);
  speaker.setItem("a");
  speaker.play(block());
  expect(sources[0]!.at).toBeCloseTo(0.2);
  context.currentTime = 0.45;
  speaker.play(block());
  expect(sources[1]!.at).toBeCloseTo(0.45 + 0.35);
  expect(speaker.takeGaps()).toEqual({ count: 1, ms: 500, reserveMs: 350 });
  expect(speaker.takeGaps()).toBeNull();
  context.currentTime = 3;
  speaker.play(block());
  expect(sources[2]!.at).toBeCloseTo(3.8);
  speaker.takeGaps();
  for (let reply = 0; reply < 20; reply += 1) {
    context.currentTime += 5;
    speaker.setItem(`later ${reply}`);
    speaker.play(block());
  }
  expect(sources.at(-1)!.at - context.currentTime).toBeCloseTo(0.2);
  expect(speaker.takeGaps()).toBeNull();
});

test("a reply that was interrupted leaves no gap", () => {
  const { context } = fakeContext();
  const speaker = new Speaker(context as unknown as SpeakerContext);
  speaker.setItem("a");
  speaker.play(block());
  speaker.flush();
  context.currentTime = 2;
  speaker.play(block());
  expect(speaker.takeGaps()).toBeNull();
});

test("the speaker plays without gaps and reports how much was heard", () => {
  const { context, sources } = fakeContext();
  const speaker = new Speaker(context as unknown as SpeakerContext);
  const second = new Int16Array(24_000).fill(16_384).buffer;
  expect(speaker.flush()).toBeNull();
  speaker.setItem("a");
  speaker.play(second);
  speaker.play(second);
  speaker.setItem("b");
  speaker.play(second);
  expect(sources.map(({ at }) => at)).toEqual([0.2, 1.2, 2.2]);
  context.currentTime = 1.7;
  sources[0]!.onended!();
  expect(speaker.level()).toBeCloseTo(0.5);
  expect(speaker.remaining()).toBeCloseTo(1.5);
  const heard = speaker.flush()!;
  expect(heard.itemId).toBe("a");
  expect(heard.heardMs).toBeCloseTo(1500);
  expect(sources.slice(1).every(({ stopped }) => stopped)).toBe(true);
  expect(speaker.remaining()).toBe(0);
});
