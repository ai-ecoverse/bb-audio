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
  "currentTime" | "destination" | "createBuffer" | "createBufferSource" | "createGain"
>;

/**
 * Silence a reply begins with, so that uneven delays leave no gaps. GPT-Live sends
 * 100 ms at a time and no faster than it speaks, so nothing ever adds to that.
 */
const FIRST_RESERVE_SECONDS = 0.3;
const MIN_RESERVE_SECONDS = 0.2;
const MAX_RESERVE_SECONDS = 1;
/** How much sound there is again before a reply goes on that had none left. */
const STEP_SECONDS = 0.1;
/** Nothing that is under way takes longer. Later than that, whoever speaks made a pause. */
const LONGEST_DELAY_SECONDS = 1;
/** A block that comes later than this before its turn would lose its beginning. */
const LEAD_SECONDS = 0.02;
/** Sound that begins or ends all at once cracks. */
const FADE_SECONDS = 0.008;

interface Playing {
  source: AudioBufferSourceNode;
  itemId: string;
  start: number;
  duration: number;
  peak: number;
}

const inReserve = (seconds: number): number =>
  Math.min(MAX_RESERVE_SECONDS, Math.max(MIN_RESERVE_SECONDS, seconds));

/** Plays PCM blocks back to back and knows how much of an item has been heard. */
export class Speaker {
  readonly #context: SpeakerContext;
  readonly #out: GainNode;
  #playing: Playing[] = [];
  #cursor = 0;
  /** When it begins to fade out, unless more comes. */
  #fadeAt = 0;
  #itemId = "";
  #heardSeconds = 0;
  /** The item #heardSeconds counts. */
  #lastFinished = "";
  #reserve: number;
  /** Whether the next block starts a reply, and may come whenever it likes. */
  #isStart = true;
  /** When the first block of a reply came, and how much of it has come since. */
  #first = 0;
  #came = 0;
  /** How much later than the first one any other block came. */
  #latest = 0;
  #gaps = { count: 0, seconds: 0 };

  /** `reserve` is what the last conversation needed. */
  constructor(context: SpeakerContext, reserve = FIRST_RESERVE_SECONDS) {
    this.#context = context;
    this.#reserve = inReserve(reserve);
    this.#out = context.createGain();
    this.#out.connect(context.destination);
  }

  get reserve(): number {
    return this.#reserve;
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

  /** When to play a block that comes now. */
  #place(now: number, duration: number): number {
    const delay = now - this.#first - this.#came;
    const isNew = this.#isStart || delay > LONGEST_DELAY_SECONDS;
    if (!isNew) this.#latest = Math.max(this.#latest, delay);
    if (this.#isStart && this.#came > 0) {
      // As much as the last reply would have needed, and less again bit by bit.
      this.#reserve = inReserve(Math.max(this.#reserve * 0.9, this.#needed()));
      this.#latest = 0;
    }
    if (isNew) {
      this.#first = now;
      this.#came = 0;
    }
    this.#isStart = false;
    this.#came += duration;
    if (this.#cursor >= now + LEAD_SECONDS) return this.#cursor;
    if (isNew) return now + this.#reserve;
    const start = now + STEP_SECONDS;
    this.#gaps.count += 1;
    this.#gaps.seconds += start - this.#cursor;
    this.#reserve = inReserve(Math.max(this.#reserve, this.#needed()));
    return start;
  }

  #needed(): number {
    return this.#latest * 1.1 + 0.05;
  }

  /** Fades in where sound begins, and out where it ends for all that is known by now. */
  #fade(start: number, end: number): void {
    const { gain } = this.#out;
    if (start === this.#cursor) {
      gain.cancelScheduledValues(this.#fadeAt);
      this.#fadeAt = Math.max(this.#fadeAt, end - FADE_SECONDS);
    } else {
      gain.setValueAtTime(0, start);
      gain.linearRampToValueAtTime(1, start + FADE_SECONDS);
      this.#fadeAt = Math.max(start + FADE_SECONDS, end - FADE_SECONDS);
    }
    gain.setValueAtTime(1, this.#fadeAt);
    gain.linearRampToValueAtTime(0, Math.max(end, this.#fadeAt));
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
    source.connect(this.#out);
    const start = this.#place(this.#context.currentTime, buffer.duration);
    this.#fade(start, start + buffer.duration);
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
    if (current !== undefined) {
      const { gain } = this.#out;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(gain.value, now);
      gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
    }
    for (const entry of this.#playing) {
      if (entry.itemId === current?.itemId) heard += this.#played(entry, now);
      entry.source.onended = null;
      entry.source.stop(now + FADE_SECONDS);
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
