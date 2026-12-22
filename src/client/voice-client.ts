import type { ProviderId } from "../server/providers.ts";
import type { ClientMessage, ServerMessage, UiCommand, View } from "../shared/protocol.ts";
import { type Microphone, openAudioContext, openMicrophone, Speaker } from "./audio.ts";

const BASE = "/api/v1/plugins/audio/http";
const MAX_RETRIES = 5;

export type Phase = "idle" | "connecting" | "live" | "reconnecting";

export interface Line {
  id: string;
  role: "user" | "agent" | "action";
  text: string;
  ok?: boolean;
}

export interface VoiceState {
  phase: Phase;
  muted: boolean;
  provider: { id: ProviderId; name: string } | null;
  /** What the call has cost at a moment on this page's clock, and what each minute adds. */
  spend: { cost: number; seconds: number; perMinute: number; at: number } | null;
  lines: readonly Line[];
  /** Why the last conversation ended or did not start, until dismissed. */
  notice: { text: string; settings: boolean } | null;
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

const IDLE: VoiceState = { phase: "idle", muted: false, provider: null, spend: null, lines: [], notice: null };
const MAX_LINES = 6;

function explain(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "bb is not allowed to use the microphone. Allow it in your browser, then try again.";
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
  speaking(): boolean {
    return (this.#call?.speaker.remaining() ?? 0) > 0;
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

  async start(): Promise<void> {
    if (this.#call !== null) return;
    this.#set({ ...IDLE, phase: "connecting" });
    const call = new Call(this.#devices, {
      view: () => this.#view,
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
  ui(command: UiCommand): void;
  set(change: Partial<VoiceState>): void;
  line(line: Line, append: boolean): void;
  ended(notice: VoiceState["notice"]): void;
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
  #muted = false;
  #closed = false;
  #retries = 0;
  #actions = 0;

  constructor(devices: VoiceDevices, host: CallHost) {
    this.#devices = devices;
    this.#host = host;
    this.#context = devices.openAudioContext();
    this.speaker = new Speaker(this.#context);
  }

  level(): number {
    return this.speaker.level() || (this.#muted ? 0 : this.#micPeak);
  }

  async open(): Promise<void> {
    try {
      void this.#context.resume();
      this.#microphone = await this.#devices.openMicrophone(
        this.#context,
        `${BASE}/microphone.js`,
        (pcm, peak) => {
          this.#micPeak = peak;
          if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(pcm);
        },
      );
    } catch (error) {
      this.#finish({ text: explain(error), settings: false });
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
    this.#microphone?.setMuted(muted);
  }

  stop(): void {
    this.send({ type: "stop" });
    this.speaker.flush();
    this.#finish(null);
  }

  #connect(): void {
    const url = new URL(`${BASE}/voice`, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = this.#devices.openSocket(url.href);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    socket.onopen = () => this.send({ type: "start", view: this.#host.view() });
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data === "string") this.#receive(JSON.parse(data) as ServerMessage);
      else this.speaker.play(data);
    };
    socket.onclose = () => {
      if (this.#closed || this.#socket !== socket) return;
      if (this.#retries >= MAX_RETRIES) {
        this.#finish({ text: "The connection to bb was lost.", settings: false });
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
        const { cost, seconds, perMinute } = message;
        this.#host.set({ spend: { cost, seconds, perMinute, at: performance.now() } });
        return;
      }
      case "item":
        this.speaker.setItem(message.itemId);
        return;
      case "flush": {
        const heard = this.speaker.flush();
        if (heard !== null) this.send({ type: "heard", ...heard });
        return;
      }
      case "transcript": {
        const { role, itemId, text, final } = message;
        const line = { id: `${role}:${itemId}`, role, text };
        this.#host.line(line, role === "agent" && !final);
        return;
      }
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
      idle: "Hung up after a while of silence.",
      replaced: "The conversation moved to another device or window.",
      error: message ?? "The voice service failed.",
    };
    const text = texts[reason];
    const notice = text === null ? null : { text, settings: needsSettings === true };
    this.#microphone?.setMuted(true);
    // Let the goodbye finish.
    setTimeout(() => this.#finish(notice), reason === "user" ? this.speaker.remaining() * 1000 : 0);
  }

  #finish(notice: VoiceState["notice"]): void {
    if (this.#closed) return;
    this.#closed = true;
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
