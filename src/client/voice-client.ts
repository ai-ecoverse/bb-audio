import type { ProviderId } from "../server/providers.ts";
import type { Device } from "../shared/devices.ts";
import type { ClientMessage, ServerMessage, Subject, UiCommand, View } from "../shared/protocol.ts";
import { type Microphone, openAudioContext, openMicrophone, Speaker } from "./audio.ts";
import { Wave } from "./wave.ts";

const BASE = "/api/v1/plugins/audio/http";
const MAX_RETRIES = 5;

export type Phase = "idle" | "connecting" | "live" | "reconnecting";

export interface Line {
  id: string;
  role: "user" | "agent" | "action";
  text: string;
  ok?: boolean;
}

/** An answer the voice gave for the user, and until when on this page's clock it can be taken back. */
export interface GivenAnswer {
  id: string;
  entryId: string;
  label: string;
  to: string;
  undoUntil: number;
}

export interface VoiceState {
  phase: Phase;
  muted: boolean;
  /** The user has said something, or a tool runs, and no answer has come yet. */
  thinking: boolean;
  /** When the call ends unless somebody speaks, on this page's clock. */
  hangsUpAt: number | null;
  subject: Subject | null;
  answers: readonly GivenAnswer[];
  provider: { id: ProviderId; name: string } | null;
  /** What the call has cost at a moment on this page's clock, and what each minute adds. */
  spend: { cost: number; seconds: number; perMinute: number; weekBefore: number | null; at: number } | null;
  lines: readonly Line[];
  /** Why the last conversation ended or did not start, until dismissed. */
  notice: { text: string; settings: boolean; failed: boolean } | null;
}

export interface VoiceUi {
  run(command: UiCommand): void;
}

export interface VoiceDevices {
  openAudioContext(): AudioContext;
  openMicrophone: typeof openMicrophone;
  openSocket(url: string): WebSocket;
}

const browserDevices: VoiceDevices = {
  openAudioContext,
  openMicrophone,
  openSocket: (url) => new WebSocket(url),
};

const IDLE: VoiceState = {
  phase: "idle",
  muted: false,
  thinking: false,
  hangsUpAt: null,
  subject: null,
  answers: [],
  provider: null,
  spend: null,
  lines: [],
  notice: null,
};
const MAX_LINES = 200;
/** Not everything the user says gets an answer. */
const THINKING_MS = 5000;

function explain(error: unknown, inApp: boolean): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    const place = inApp ? "this device's settings" : "your browser";
    return `No microphone access. Allow it in ${place}.`;
  }
  if (error instanceof DOMException && error.name === "NotFoundError") return "No microphone was found.";
  return error instanceof Error ? error.message : String(error);
}

/** The one conversation of this page: microphone, speaker and the socket between them. */
export class VoiceClient {
  readonly #devices: VoiceDevices;
  readonly #listeners = new Set<() => void>();
  #state = IDLE;
  #view: View = { threadId: null, projectId: null };
  #ui: VoiceUi | null = null;
  #call: Call | null = null;
  #showsCards = false;

  constructor(devices: VoiceDevices = browserDevices) {
    this.#devices = devices;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly state = (): VoiceState => this.#state;

  /** 0 to 1: the agent's voice while it speaks, the microphone otherwise. */
  level(): number {
    return this.#call?.level() ?? 0;
  }
  /** How loud each side is, from 0 to 1. */
  levels(): { input: number; output: number } {
    return this.#call?.levels() ?? { input: 0, output: 0 };
  }
  /** The microphone's sound since this was last asked, or undefined while it is off. */
  takeWave(): number[] | undefined {
    return this.#call?.takeWave();
  }
  speaking(): boolean {
    return (this.#call?.speaker.remaining() ?? 0) > 0;
  }

  /** Whether an app shows the conversation, with the card it is about. */
  setShowsCards(showsCards: boolean): void {
    this.#showsCards = showsCards;
  }

  sendText(text: string): boolean {
    const words = text.trim();
    if (words === "" || this.#state.phase !== "live") return false;
    this.#call?.send({ type: "text", text: words });
    return true;
  }

  undo(answerId: string): void {
    this.#call?.send({ type: "undo", answerId });
  }

  /** Lets the voice know what the user did about an entry on the screen. */
  noteAnswer(entryId: string, label: string, isUndone: boolean): void {
    this.#call?.send({ type: "answered", entryId, label: label.slice(0, 200), isUndone });
  }

  setUi(ui: VoiceUi | null): void {
    this.#ui = ui;
  }

  setView(view: View): void {
    if (view.threadId === this.#view.threadId && view.projectId === this.#view.projectId) return;
    this.#view = view;
    this.#call?.send({ type: "view", view });
  }

  /** The talk button: start a conversation, or mute and unmute the running one. */
  toggle(): void {
    if (this.#call === null) void this.start();
    else this.setMuted(!this.#state.muted);
  }

  setMuted(muted: boolean): void {
    this.#call?.setMuted(muted);
    if (this.#call !== null) this.#set({ muted });
  }

  dismiss(): void {
    this.#set({ notice: null });
  }

  async start(device?: Device): Promise<void> {
    if (this.#call !== null) return;
    this.#set({ ...IDLE, phase: "connecting" });
    const call = new Call(this.#devices, {
      view: () => this.#view,
      showsCards: this.#showsCards,
      device,
      state: () => this.#state,
      ui: (command) => {
        if (this.#ui === null) throw new Error("The page is not ready.");
        this.#ui.run(command);
      },
      set: (change) => {
        if (this.#call === call) this.#set(change);
      },
      line: (line, append) => {
        if (this.#call === call) this.#line(line, append);
      },
      ended: (notice) => {
        if (this.#call !== call) return;
        this.#call = null;
        this.#set({ ...IDLE, notice });
      },
    });
    this.#call = call;
    await call.open();
  }

  stop(): void {
    this.#call?.stop();
  }

  #set(change: Partial<VoiceState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  #line(line: Line, append: boolean): void {
    const lines = [...this.#state.lines];
    const at = lines.findIndex(({ id }) => id === line.id);
    if (at === -1) lines.push(line);
    else lines[at] = append ? { ...line, text: lines[at]!.text + line.text } : line;
    this.#set({ lines: lines.slice(-MAX_LINES) });
  }
}

interface CallHost {
  view(): View;
  showsCards: boolean;
  device: Device | undefined;
  state(): VoiceState;
  ui(command: UiCommand): void;
  set(change: Partial<VoiceState>): void;
  line(line: Line, append: boolean): void;
  ended(notice: VoiceState["notice"]): void;
}

const RESERVE_KEY = "bb-audio:reserve";

/** How much silence a reply needed here last time, in seconds. */
function keptReserve(): number | undefined {
  try {
    return Number(localStorage.getItem(RESERVE_KEY)) || undefined;
  } catch {
    return undefined;
  }
}

function keepReserve(seconds: number): void {
  try {
    localStorage.setItem(RESERVE_KEY, seconds.toFixed(3));
  } catch {
    // Without storage the next conversation starts from the usual.
  }
}

class Call {
  readonly speaker: Speaker;
  readonly #devices: VoiceDevices;
  readonly #host: CallHost;
  readonly #context: AudioContext;
  #microphone: Microphone | undefined;
  #socket: WebSocket | undefined;
  #wakeLock: { release(): Promise<void> } | undefined;
  #micPeak = 0;
  readonly #wave = new Wave();
  #muted = false;
  #closed = false;
  /** Whether the conversation is over, and only its goodbye is still to be heard. */
  #isEnding = false;
  #retries = 0;
  #actions = 0;
  #isWorking = false;
  #thinking: ReturnType<typeof setTimeout> | undefined;

  constructor(devices: VoiceDevices, host: CallHost) {
    this.#devices = devices;
    this.#host = host;
    this.#context = devices.openAudioContext();
    this.speaker = new Speaker(this.#context, keptReserve());
  }

  level(): number {
    const { input, output } = this.levels();
    return output || input;
  }

  levels(): { input: number; output: number } {
    return { input: this.#muted ? 0 : this.#micPeak, output: this.speaker.level() };
  }

  takeWave(): number[] | undefined {
    return this.#muted || this.#microphone === undefined ? undefined : this.#wave.take();
  }

  async open(): Promise<void> {
    try {
      void this.#context.resume();
      this.#microphone = await this.#devices.openMicrophone(
        this.#context,
        `${BASE}/microphone.js`,
        (pcm, peak) => {
          this.#micPeak = peak;
          if (!this.#muted) this.#wave.push(pcm);
          if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(pcm);
        },
      );
    } catch (error) {
      this.#finish({ text: explain(error, this.#host.showsCards), settings: false, failed: true });
      return;
    }
    if (this.#closed) {
      this.#microphone.close();
      return;
    }
    this.#microphone.setMuted(this.#muted);
    void this.#keepAwake();
    this.#connect();
  }

  send(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    if (muted) this.#wave.clear();
    this.#microphone?.setMuted(muted);
  }

  stop(): void {
    this.#reportGaps();
    this.send({ type: "stop" });
    this.speaker.flush();
    this.#finish(null);
  }

  /** Only the server keeps a log. */
  #reportGaps(): void {
    const gaps = this.speaker.takeGaps();
    if (gaps !== null) this.send({ type: "gaps", ...gaps });
  }

  #connect(): void {
    const url = new URL(`${BASE}/voice`, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = this.#devices.openSocket(url.href);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    const { showsCards, device } = this.#host;
    socket.onopen = () =>
      this.send({
        type: "start",
        view: this.#host.view(),
        ...(showsCards ? { showsCards } : {}),
        ...(device === undefined ? {} : { device }),
      });
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data === "string") this.#receive(JSON.parse(data) as ServerMessage);
      else this.speaker.play(data);
    };
    socket.onclose = () => {
      if (this.#closed || this.#isEnding || this.#socket !== socket) return;
      if (this.#retries >= MAX_RETRIES) {
        this.#finish({ text: "Connection lost.", settings: false, failed: true });
        return;
      }
      this.#host.set({ phase: "reconnecting" });
      setTimeout(() => {
        if (!this.#closed) this.#connect();
      }, 500 * 2 ** this.#retries);
      this.#retries += 1;
    };
  }

  #receive(message: ServerMessage): void {
    switch (message.type) {
      case "ready":
        this.#retries = 0;
        this.#host.set({ phase: "live", provider: { id: message.providerId, name: message.provider } });
        return;
      case "reconnecting":
        this.#host.set({ phase: "reconnecting" });
        return;
      case "spend": {
        const { cost, seconds, perMinute, weekBefore } = message;
        this.#host.set({ spend: { cost, seconds, perMinute, weekBefore, at: performance.now() } });
        return;
      }
      case "item":
        this.#reportGaps();
        this.speaker.setItem(message.itemId);
        this.#think(false);
        return;
      case "flush": {
        this.#think(false);
        const heard = this.speaker.flush();
        if (heard !== null) this.send({ type: "heard", ...heard });
        return;
      }
      case "transcript": {
        const { role, itemId, text, final } = message;
        const line = { id: `${role}:${itemId}`, role, text };
        this.#host.line(line, role === "agent" && !final);
        this.#think(role === "user" && final);
        return;
      }
      case "working":
        this.#isWorking = message.isWorking;
        this.#think(message.isWorking);
        return;
      case "quiet":
        this.#host.set({ hangsUpAt: performance.now() + message.hangsUpInMs });
        return;
      case "subject":
        this.#host.set({ subject: message.subject });
        return;
      case "answer": {
        const { id, entryId, label, to, undoMs } = message;
        const now = performance.now();
        const open = this.#host.state().answers.filter(({ undoUntil }) => undoUntil > now);
        this.#host.set({ answers: [...open, { id, entryId, label, to, undoUntil: now + undoMs }] });
        return;
      }
      case "answer_undone":
        this.#host.set({ answers: this.#host.state().answers.filter(({ id }) => id !== message.id) });
        return;
      case "action":
        this.#actions += 1;
        this.#host.line(
          { id: `action:${this.#actions}`, role: "action", text: message.label, ok: message.ok },
          false,
        );
        return;
      case "ui":
        this.#runUi(message.id, message.command);
        return;
      case "ended":
        this.#ended(message);
        return;
    }
  }

  /** Whoever speaks also breaks the silence. */
  #think(isThinking: boolean): void {
    clearTimeout(this.#thinking);
    const thinking = isThinking || this.#isWorking;
    const state = this.#host.state();
    if (state.thinking !== thinking || state.hangsUpAt !== null) this.#host.set({ thinking, hangsUpAt: null });
    if (thinking && !this.#isWorking) {
      this.#thinking = setTimeout(() => this.#host.set({ thinking: false }), THINKING_MS);
    }
  }

  #runUi(id: string, command: UiCommand): void {
    try {
      this.#host.ui(command);
      this.send({ type: "ui_result", id, ok: true });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.send({ type: "ui_result", id, ok: false, detail });
    }
  }

  #ended({ reason, message, needsSettings }: Extract<ServerMessage, { type: "ended" }>): void {
    if (reason === "reload") {
      // The plugin was updated: the socket closes next, and reconnecting reaches the new version.
      return;
    }
    const texts = {
      user: null,
      idle: "Hung up after silence.",
      replaced: "Moved to another device.",
      error: message ?? "The voice service failed.",
    };
    const text = texts[reason];
    const notice = text === null ? null : { text, settings: needsSettings === true, failed: reason === "error" };
    this.#microphone?.setMuted(true);
    this.#isEnding = true;
    // Let the goodbye finish.
    setTimeout(() => this.#finish(notice), reason === "user" ? this.speaker.remaining() * 1000 : 0);
  }

  #finish(notice: VoiceState["notice"]): void {
    if (this.#closed) return;
    this.#closed = true;
    keepReserve(this.speaker.reserve);
    clearTimeout(this.#thinking);
    this.#microphone?.close();
    this.#socket?.close(1000);
    void this.#wakeLock?.release().catch(() => undefined);
    void this.#context.close().catch(() => undefined);
    this.#host.ended(notice);
  }

  /** A phone that locks its screen also takes the microphone away. */
  async #keepAwake(): Promise<void> {
    try {
      const lock = await navigator.wakeLock?.request("screen");
      if (this.#closed) await lock?.release();
      else this.#wakeLock = lock;
    } catch {
      // Refused on low battery or in a hidden page; the conversation works without it.
    }
  }
}
