// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Speaker, type SpeakerContext } from "../src/client/audio.ts";
import { VoiceClient } from "../src/client/voice-client.ts";
import type { ServerMessage } from "../src/shared/protocol.ts";

/** Its loudness at any time, as the events scheduled for it make it. */
class FakeGain {
  #events: Array<{ at: number; to: number; isRamp: boolean }> = [];
  value = 1;
  cancelScheduledValues(at: number) {
    this.#events = this.#events.filter((event) => event.at < at);
  }
  setValueAtTime(to: number, at: number) {
    this.#add({ at, to, isRamp: false });
  }
  linearRampToValueAtTime(to: number, at: number) {
    this.#add({ at, to, isRamp: true });
  }
  #add(event: { at: number; to: number; isRamp: boolean }) {
    this.#events = [...this.#events, event].sort((a, b) => a.at - b.at);
  }
  at(time: number): number {
    const before = this.#events.filter((event) => event.at <= time).at(-1) ?? { at: 0, to: 1 };
    const next = this.#events.find((event) => event.at > time);
    if (next?.isRamp !== true) return before.to;
    return before.to + ((next.to - before.to) * (time - before.at)) / (next.at - before.at);
  }
}

function fakeContext() {
  const gain = new FakeGain();
  const sources: Array<{ onended: (() => void) | null; stopped: boolean; at: number }> = [];
  const context = {
    currentTime: 0,
    destination: {},
    resume: async () => undefined,
    close: vi.fn(async () => undefined),
    createGain: () => ({ gain, connect: () => undefined }),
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
  return { context, sources, gain };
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

test("a goodbye is heard to its end, and nothing connects again", async () => {
  const { client, call } = setup();
  const socket = await call();
  vi.useFakeTimers();
  socket.server({ type: "item", itemId: "1" });
  socket.onmessage?.({ data: new Int16Array(24_000).buffer } as MessageEvent<ArrayBuffer>);
  socket.server({ type: "ended", reason: "user", cost: 0 });
  socket.drop();
  expect(client.state().phase).toBe("live");
  vi.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(1);
  expect(client.state()).toMatchObject({ phase: "idle", notice: null });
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

/** Blocks of 100 ms, each as many seconds late. */
function reply(
  speaker: Speaker,
  { context, sources }: ReturnType<typeof fakeContext>,
  from: number,
  delays: number[],
): number[] {
  const before = sources.length;
  speaker.setItem(`reply ${from}`);
  delays.forEach((delay, turn) => {
    context.currentTime = from + turn * 0.1 + delay;
    speaker.play(block());
  });
  return sources.slice(before).map(({ at }) => Number((at - from).toFixed(3)));
}

test("the speaker keeps as much in reserve as it takes", () => {
  const fake = fakeContext();
  const speaker = new Speaker(fake.context as unknown as SpeakerContext, 0.4);
  expect(reply(speaker, fake, 10, [0, 0.1, 0.3, 0])).toEqual([0.4, 0.5, 0.6, 0.7]);
  expect(speaker.takeGaps()).toBeNull();
  reply(speaker, fake, 20, [0]);
  expect(speaker.reserve).toBeCloseTo(0.38);
  for (let turn = 3; turn < 20; turn += 1) reply(speaker, fake, turn * 10, [0]);
  expect(speaker.reserve).toBe(0.2);
});

test("the speaker goes on soon after a gap, and has more in reserve from then on", () => {
  const fake = fakeContext();
  const speaker = new Speaker(fake.context as unknown as SpeakerContext, 0.2);
  expect(reply(speaker, fake, 10, [0, 0, 0.6, 0.6])).toEqual([0.2, 0.3, 0.9, 1]);
  expect(speaker.takeGaps()).toEqual({ count: 1, ms: 500, reserveMs: 710 });
  expect(speaker.takeGaps()).toBeNull();
  expect(reply(speaker, fake, 20, [0])).toEqual([0.71]);
});

test("a pause in the middle of a reply is no gap", () => {
  const fake = fakeContext();
  const speaker = new Speaker(fake.context as unknown as SpeakerContext, 0.3);
  expect(reply(speaker, fake, 10, [0, 0, 4, 4])).toEqual([0.3, 0.4, 4.5, 4.6]);
  expect(speaker.takeGaps()).toBeNull();
  reply(speaker, fake, 20, [0]);
  expect(speaker.reserve).toBeCloseTo(0.27);
});

test("a block that comes at the last moment is not cut short", () => {
  const fake = fakeContext();
  const speaker = new Speaker(fake.context as unknown as SpeakerContext, 0.2);
  expect(reply(speaker, fake, 10, [0, 0.19])).toEqual([0.2, 0.39]);
  expect(speaker.takeGaps()?.count).toBe(1);
});

test("sound never begins or ends all at once", () => {
  const fake = fakeContext();
  const { gain, context } = fake;
  const speaker = new Speaker(context as unknown as SpeakerContext, 0.2);
  reply(speaker, fake, 10, [0, 0, 0.6]);
  expect([10.2, 10.4, 10.9, 11].map((time) => Math.round(gain.at(time) * 100) / 100)).toEqual([0, 0, 0, 0]);
  expect(gain.at(10.204)).toBeCloseTo(0.5);
  for (const time of [10.21, 10.299, 10.3, 10.301, 10.39, 10.95]) expect(gain.at(time)).toBe(1);
  expect(gain.at(10.396)).toBeCloseTo(0.5);
  context.currentTime = 10.95;
  speaker.flush();
  expect(gain.at(10.954)).toBeCloseTo(0.5);
  expect(gain.at(10.96)).toBe(0);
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
  expect(sources.map(({ at }) => at)).toEqual([0.3, 1.3, 2.3]);
  context.currentTime = 1.8;
  sources[0]!.onended!();
  expect(speaker.level()).toBeCloseTo(0.5);
  expect(speaker.remaining()).toBeCloseTo(1.5);
  const heard = speaker.flush()!;
  expect(heard.itemId).toBe("a");
  expect(heard.heardMs).toBeCloseTo(1500);
  expect(sources.slice(1).every(({ stopped }) => stopped)).toBe(true);
  expect(speaker.remaining()).toBe(0);
});
