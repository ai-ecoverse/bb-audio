import { SAMPLE_RATE } from "../shared/sample-rate.ts";

export interface Microphone {
  setMuted(muted: boolean): void;
  close(): void;
}

/** 24 kHz where the browser lets a microphone into such a context, its own rate elsewhere. */
export function openAudioContext(): AudioContext {
  try {
    return new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
  } catch {
    return new AudioContext({ latencyHint: "interactive" });
  }
}

export async function openMicrophone(
  context: AudioContext,
  workletUrl: string,
  onBlock: (pcm: ArrayBuffer, peak: number) => void,
): Promise<Microphone> {
  if (navigator.mediaDevices?.getUserMedia === undefined) {
    throw new Error("This page cannot use a microphone. Open bb over https or on localhost.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  try {
    await context.audioWorklet.addModule(workletUrl);
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, "bb-microphone", { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }: MessageEvent<{ pcm: ArrayBuffer; peak: number }>) =>
      onBlock(data.pcm, data.peak);
    source.connect(node);
    return {
      setMuted(muted) {
        for (const track of stream.getAudioTracks()) track.enabled = !muted;
      },
      close() {
        node.port.onmessage = null;
        source.disconnect();
        stop();
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}

/** The part of an AudioContext the speaker needs, so tests can stand in for it. */
export type SpeakerContext = Pick<
  AudioContext,
  "currentTime" | "destination" | "createBuffer" | "createBufferSource"
>;

/**
 * Kept in reserve, so that uneven delays leave no gaps. GPT-Live sends 100 ms at
 * a time and no faster than it speaks, so nothing ever adds to what a reply began with.
 */
const RESERVE_SECONDS = 0.2;
const MAX_RESERVE_SECONDS = 0.8;
/** How much more a gap asks for at least. */
const STEP_SECONDS = 0.1;

interface Playing {
  source: AudioBufferSourceNode;
  itemId: string;
  start: number;
  duration: number;
  peak: number;
}

/** Plays PCM blocks back to back and knows how much of an item has been heard. */
export class Speaker {
  readonly #context: SpeakerContext;
  #playing: Playing[] = [];
  #cursor = 0;
  #itemId = "";
  #heardSeconds = 0;
  /** The item #heardSeconds counts. */
  #lastFinished = "";
  #reserve = RESERVE_SECONDS;
  /** Whether the next block starts a reply, and may come whenever it likes. */
  #isStart = true;
  #gaps = { count: 0, seconds: 0 };

  constructor(context: SpeakerContext) {
    this.#context = context;
  }

  setItem(itemId: string): void {
    this.#itemId = itemId;
    this.#isStart = true;
  }

  /** How often and how long a reply stopped for want of sound, since this was last asked. */
  takeGaps(): { count: number; ms: number; reserveMs: number } | null {
    const { count, seconds } = this.#gaps;
    if (count === 0) return null;
    this.#gaps = { count: 0, seconds: 0 };
    return { count, ms: Math.round(seconds * 1000), reserveMs: Math.round(this.#reserve * 1000) };
  }

  /** The more the blocks are late, the more is kept in reserve, and less again once they are on time. */
  #startAfter(late: number): number {
    if (this.#isStart) {
      this.#reserve = Math.max(RESERVE_SECONDS, this.#reserve * 0.9);
      return this.#reserve;
    }
    this.#reserve = Math.min(MAX_RESERVE_SECONDS, this.#reserve + Math.max(late, STEP_SECONDS));
    this.#gaps.count += 1;
    this.#gaps.seconds += late + this.#reserve;
    return this.#reserve;
  }

  play(pcm: ArrayBuffer): void {
    const samples = new Int16Array(pcm);
    if (samples.length === 0) return;
    const buffer = this.#context.createBuffer(1, samples.length, SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    let peak = 0;
    for (let at = 0; at < samples.length; at += 1) {
      const value = samples[at]! / 32768;
      channel[at] = value;
      peak = Math.max(peak, Math.abs(value));
    }
    const source = this.#context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#context.destination);
    const now = this.#context.currentTime;
    const late = now - this.#cursor;
    const start = late < 0 ? this.#cursor : now + this.#startAfter(late);
    this.#isStart = false;
    const entry = { source, itemId: this.#itemId, start, duration: buffer.duration, peak };
    source.onended = () => this.#finish(entry);
    source.start(start);
    this.#cursor = start + buffer.duration;
    this.#playing.push(entry);
  }

  /** Stop at once. Returns what was being said and how much of it was heard. */
  flush(): { itemId: string; heardMs: number } | null {
    const now = this.#context.currentTime;
    const current = this.#playing.find(({ start, duration }) => start + duration > now);
    let heard = this.#lastFinished === current?.itemId ? this.#heardSeconds : 0;
    for (const entry of this.#playing) {
      if (entry.itemId === current?.itemId) heard += this.#played(entry, now);
      entry.source.onended = null;
      entry.source.stop();
    }
    this.#playing = [];
    this.#cursor = 0;
    this.#heardSeconds = 0;
    this.#lastFinished = "";
    this.#isStart = true;
    return current === undefined ? null : { itemId: current.itemId, heardMs: heard * 1000 };
  }

  /** Loudness of what is audible right now, 0 when nothing plays. */
  level(): number {
    const now = this.#context.currentTime;
    const entry = this.#playing.find(({ start, duration }) => start <= now && start + duration > now);
    return entry?.peak ?? 0;
  }

  /** Seconds until everything received so far has been played. */
  remaining(): number {
    return Math.max(0, this.#cursor - this.#context.currentTime);
  }

  #finish(entry: Playing): void {
    this.#playing = this.#playing.filter((other) => other !== entry);
    if (this.#lastFinished !== entry.itemId) this.#heardSeconds = 0;
    this.#lastFinished = entry.itemId;
    this.#heardSeconds += entry.duration;
  }

  #played(entry: Playing, now: number): number {
    return Math.min(entry.duration, Math.max(0, now - entry.start));
  }
}
