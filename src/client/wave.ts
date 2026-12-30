import { SAMPLE_RATE } from "../shared/sample-rate.ts";

export const WAVE_STEPS = 32;
/** Whoever asks later than this gets only the latest sound. */
const KEPT_SECONDS = 0.2;

/** The microphone's latest sound, to be drawn: a ring that is filled in blocks and emptied when asked. */
export class Wave {
  readonly #ring = new Int16Array(SAMPLE_RATE * KEPT_SECONDS);
  /** Where the next sample goes. */
  #end = 0;
  #count = 0;

  push(pcm: ArrayBuffer): void {
    const size = this.#ring.length;
    const samples = new Int16Array(pcm).subarray(-size);
    const untilEdge = Math.min(samples.length, size - this.#end);
    this.#ring.set(samples.subarray(0, untilEdge), this.#end);
    this.#ring.set(samples.subarray(untilEdge), 0);
    this.#end = (this.#end + samples.length) % size;
    this.#count = Math.min(size, this.#count + samples.length);
  }

  clear(): void {
    this.#count = 0;
  }

  /**
   * What came since this was last asked, as 32 numbers from -1 to 1, oldest first: of each step
   * the sample farthest from 0. With fewer samples than steps, zeros come before them.
   */
  take(): number[] {
    const size = this.#ring.length;
    const span = Math.max(this.#count, WAVE_STEPS);
    const missing = span - this.#count;
    const start = this.#end - this.#count + size;
    const wave: number[] = [];
    for (let step = 0; step < WAVE_STEPS; step += 1) {
      const to = Math.floor(((step + 1) * span) / WAVE_STEPS);
      let peak = 0;
      for (let at = Math.max(missing, Math.floor((step * span) / WAVE_STEPS)); at < to; at += 1) {
        const sample = this.#ring[(start + at - missing) % size]!;
        if (Math.abs(sample) > Math.abs(peak)) peak = sample;
      }
      wave.push(peak / 32768);
    }
    this.#count = 0;
    return wave;
  }
}
