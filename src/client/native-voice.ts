import type { Device } from "../shared/devices.ts";
import type { Subject } from "../shared/protocol.ts";
import type { Line, VoiceClient, VoiceState } from "./voice-client.ts";

const VERSION = 1;
const LEVEL_MS = 66;
const PAUSE_MS = 700;

type CallState =
  | "idle"
  | "connecting"
  | "reconnecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "ended"
  | "failed";

export interface NativeCall {
  state: CallState;
  muted: boolean;
  reason: string | null;
  needsSettings: boolean;
  hangsUpAt: number | null;
  provider: string | null;
  spend: { at: number; seconds: number; cost: number; perMinute: number; weekBefore: number | null } | null;
  subject: Subject | null;
  lines: readonly Line[];
  answers: ReadonlyArray<{ id: string; entryId: string; label: string; to: string; undoUntil: number }>;
}

export interface Voices {
  provider: string;
  chosen: string;
  voices: Array<{ id: string; name: string; language: string | null }>;
}

export interface NativeVoiceControls {
  version: number;
  /** `device` is what the user talks on; one that is not known counts as not given. */
  start(options?: { device?: Device }): void;
  setMuted(muted: boolean): void;
  hangUp(): void;
  sendText(text: string): boolean;
  undo(answerId: string): void;
  noteAnswer(entryId: string, label: string, isUndone: boolean): void;
  dismiss(): void;
  voices(): Promise<Voices>;
  setVoice(id: string): Promise<void>;
  openSettings(): void;
}

export interface NativeVoice {
  attach(controls: NativeVoiceControls): (() => void) | void;
  update(call: NativeCall): void;
  /** `wave` is the microphone's sound since the last call, left out while it is off. */
  setLevels?(levels: { input: number; output: number; wave?: number[] }): void;
}

export type NativeVoiceServices = Pick<NativeVoiceControls, "voices" | "setVoice" | "openSettings">;

export function nativeVoice(): NativeVoice | null {
  const { bb } = window as { bb?: { native?: { voice?: NativeVoice } } };
  return bb?.native?.voice ?? null;
}

function stateOf({ phase, notice, thinking }: VoiceState, isSpeaking: boolean): CallState {
  switch (phase) {
    case "idle":
      return notice === null ? "idle" : notice.failed ? "failed" : "ended";
    case "live":
      return isSpeaking ? "speaking" : thinking ? "thinking" : "listening";
    default:
      return phase;
  }
}

export function describeCall(state: VoiceState, isSpeaking: boolean): NativeCall {
  const epoch = Date.now() - performance.now();
  const { muted, notice, hangsUpAt, provider, spend, subject, lines, answers } = state;
  return {
    state: stateOf(state, isSpeaking),
    muted,
    reason: notice?.text ?? null,
    needsSettings: notice?.settings ?? false,
    hangsUpAt: hangsUpAt === null ? null : hangsUpAt + epoch,
    provider: provider?.name ?? null,
    spend: spend === null ? null : { ...spend, at: spend.at + epoch },
    subject,
    lines,
    answers: answers.map((answer) => ({ ...answer, undoUntil: answer.undoUntil + epoch })),
  };
}

export function showInApp(voice: VoiceClient, app: NativeVoice, services: NativeVoiceServices): () => void {
  let isSpeaking = false;
  let spokeAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setInterval> | undefined;

  const update = () => app.update(describeCall(voice.state(), isSpeaking));
  const listen = () => {
    const now = performance.now();
    if (voice.speaking()) spokeAt = now;
    const wasSpeaking = isSpeaking;
    isSpeaking = now - spokeAt < PAUSE_MS;
    if (isSpeaking !== wasSpeaking) update();
    if (app.setLevels === undefined) return;
    const wave = voice.takeWave();
    app.setLevels({ ...voice.levels(), ...(wave === undefined ? {} : { wave }) });
  };
  const follow = () => {
    const isLive = voice.state().phase === "live";
    if (isLive) timer ??= setInterval(listen, LEVEL_MS);
    else {
      clearInterval(timer);
      timer = undefined;
      isSpeaking = false;
    }
    update();
  };

  voice.setShowsCards(true);
  const detach = app.attach({
    version: VERSION,
    start: (options) => void voice.start(options?.device),
    setMuted: (muted) => voice.setMuted(muted),
    hangUp: () => voice.stop(),
    sendText: (text) => voice.sendText(text),
    undo: (answerId) => voice.undo(answerId),
    noteAnswer: (entryId, label, isUndone) => voice.noteAnswer(entryId, label, isUndone),
    dismiss: () => voice.dismiss(),
    ...services,
  });
  const unsubscribe = voice.subscribe(follow);
  follow();
  return () => {
    unsubscribe();
    clearInterval(timer);
    voice.setShowsCards(false);
    detach?.();
  };
}
