// What the voice does to the orb's skin, moment by moment: the browser's half of the designer's OrbPlay.swift.
// Fingers (its `Dent` and `OrbTurn`) are left out, as the orb in the control isn't there to be touched.
import spec from "./orb.json";

const { steps: STEPS, travel: TRAVEL, delay: DELAY, low: LOW, high: HIGH } = spec.play.voice;
/** For each touch its place on the ball, how deep the dent is, how far its wave has run and how high that is. */
const TOUCH_NUMBERS = 6;

const TAPE_STEPS = 256;
/** Steps of the tape in a second. */
const RATE = (STEPS - 1) / TRAVEL;
/** How much sound a wave is taken for that comes after none. */
const FIRST_SECONDS = 0.07;
const LONGEST_SECONDS = 0.25;

function smooth(value: number, low: number, high: number): number {
  const x = Math.min(1, Math.max(0, (value - low) / (high - low)));
  return x * x * (3 - 2 * x);
}

/**
 * Makes ripples of a voice. A height for each hundredth of a second or so lies on a tape that
 * runs from the edge of the orb to its middle. A loud sound makes high rings, a low one wide
 * ones, a whistle fine ones, and a "p" a single one.
 */
export class OrbVoice {
  readonly #tape = new Float64Array(TAPE_STEPS);
  /** The step that's written next. */
  #end = 0;
  #turn = 0;
  #loud = 0;
  #fine = 0.4;
  #heardAt = Number.NEGATIVE_INFINITY;

  /** `wave` is from -1 to 1, the oldest first; `level` from 0 to 1; `time` in seconds. */
  hear(wave: readonly number[], level: number, time: number): void {
    if (wave.length === 0) return;
    const past = time - this.#heardAt;
    this.#heardAt = time;
    const start = time - (past > 0 && past < LONGEST_SECONDS ? past : FIRST_SECONDS);
    let most = 0;
    let sum = 0;
    let squares = 0;
    let turns = 0;
    let before = 0;
    for (const value of wave) {
      const size = Math.abs(value);
      most = Math.max(most, size);
      sum += size;
      squares += value * value;
      if (before * value < 0) turns += 1;
      before = value;
    }
    const mean = sum / wave.length;
    const volume = Math.min(1, Math.max(level, Math.sqrt(squares / wave.length) * 1.6));
    if (most > 0.02 && volume > 0.03) {
      // A whistle is even, and quick. A voice comes in thrusts.
      const quick = smooth(turns / (wave.length - 1), 0.12, 0.6);
      const even = smooth(mean / most, 0.72, 0.95);
      this.#fine += (Math.min(1, 0.15 * quick + 0.85 * even) - this.#fine) * 0.7;
    } else if (volume > 0.15) {
      // Averages of something so high are nothing.
      this.#fine += (1 - this.#fine) * 0.7;
    }
    const last = Math.floor(time * RATE);
    this.#skip(Math.min(last, Math.floor(start * RATE)));
    const width = wave.length / Math.max(1, (time - start) * RATE);
    while (this.#end < last) {
      const middle = ((this.#end / RATE - start) / (time - start)) * wave.length;
      const from = Math.min(wave.length - 1, Math.max(0, Math.trunc(middle - width / 2)));
      const to = Math.min(wave.length - 1, Math.max(from, Math.trunc(middle + width / 2)));
      let part = 0;
      for (let at = from; at <= to; at += 1) part += Math.abs(wave[at]!);
      const share =
        most > 0.02 ? part / (to - from + 1) / Math.max(mean, 0.4 * most) : volume > 0.15 ? 1 : 0;
      this.#write(Math.min(1, volume * share));
    }
  }

  /** Whether anything heard is still on its way to the middle, silence included. */
  isHeard(time: number): boolean {
    return time - this.#heardAt <= TRAVEL + DELAY;
  }

  /** Fills in the heights from the edge to the middle. */
  heights(time: number, into: Float32Array): void {
    const now = (time - DELAY) * RATE;
    for (let ago = 0; ago < STEPS; ago += 1) {
      const place = now - ago;
      const step = Math.floor(place);
      const part = place - step;
      into[ago] = this.#height(step) * (1 - part) + this.#height(step + 1) * part;
    }
  }

  /** Nothing was heard until then. */
  #skip(step: number): void {
    this.#end = Math.max(this.#end, step - TAPE_STEPS);
    while (this.#end < step) this.#write(0);
  }

  #write(volume: number): void {
    const wanted = volume < 0.04 ? 0 : volume;
    // A sound out of the silence begins with a crest.
    if (wanted > 0.1 && this.#loud < 0.05) this.#turn = 0.12;
    this.#loud += (wanted - this.#loud) * (wanted > this.#loud ? 0.7 : 0.4);
    const ring = LOW.ring + (HIGH.ring - LOW.ring) * this.#fine;
    const height = LOW.height + (HIGH.height - LOW.height) * this.#fine;
    this.#turn += 1 / ring;
    this.#tape[this.#end % TAPE_STEPS] =
      this.#loud < 0.01 ? 0 : height * this.#loud ** 0.7 * Math.sin(2 * Math.PI * this.#turn);
    this.#end += 1;
  }

  #height(step: number): number {
    // The metal can't be bent sharper than this.
    return (this.#written(step - 1) + this.#written(step + 1)) * 0.25 + this.#written(step) * 0.5;
  }

  #written(step: number): number {
    return step >= 0 && step < this.#end && step > this.#end - TAPE_STEPS ? this.#tape[step % TAPE_STEPS]! : 0;
  }
}

/** All that makes the orb more than a picture, as the shader's `Life` takes it. Times in seconds. */
export class OrbPlay {
  readonly #voice = new OrbVoice();
  /** The voice's heights, then the touches, which stay 0. */
  readonly #values = new Float32Array(STEPS + spec.play.touch.most * TOUCH_NUMBERS);

  /** What the microphone heard since the last time. Leave it out while that is off. */
  hear(wave: readonly number[], level: number, time: number): void {
    this.#voice.hear(wave, level, time);
  }

  /** Null once the last of the voice has run out. The same array each time. */
  life(time: number): Float32Array | null {
    if (!this.#voice.isHeard(time)) return null;
    this.#voice.heights(time, this.#values);
    return this.#values;
  }
}
