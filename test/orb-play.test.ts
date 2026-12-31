import { expect, test } from "vitest";
import { OrbPlay, OrbVoice } from "../src/client/orb/orb-play.ts";
import spec from "../src/client/orb/orb.json";

const { steps, travel, delay } = spec.play.voice;
/** The control asks for the microphone's wave about this often. */
const CALLS_A_SECOND = 15;

type Sound = (seconds: number, at: number) => number;
/** A deep voice, four syllables a second. */
const voice: Sound = (t) => 0.6 * Math.sin(2 * Math.PI * 140 * t) * Math.max(0, Math.sin(2 * Math.PI * 4 * t));
const whistle: Sound = (_, at) => (at % 2 === 0 ? 0.4 : -0.4);
const plop: Sound = (t) => (t >= 0.6 && t < 0.63 ? 0.9 : 0);
const silence: Sound = () => 0;

const waveOf = (sound: Sound, call: number) =>
  Array.from({ length: 32 }, (_, at) => sound((call + at / 32) / CALLS_A_SECOND, at));

function hear(ears: Pick<OrbVoice, "hear">, sound: Sound, from = 0, to = CALLS_A_SECOND) {
  for (let call = from; call < to; call += 1) {
    const wave = waveOf(sound, call);
    ears.hear(wave, Math.max(...wave.map(Math.abs)), (call + 1) / CALLS_A_SECOND);
  }
}

function heightsOf(sound: Sound, time = 1): number[] {
  const ears = new OrbVoice();
  hear(ears, sound);
  const heights = new Float32Array(steps);
  ears.heights(time, heights);
  return [...heights];
}

/** How often the skin crosses its place at rest. */
const crossings = (heights: number[]) => heights.filter((height, at) => at > 0 && height * heights[at - 1]! < 0).length;

// Each fifth height after a second, from the designer's OrbPlay.swift, compiled and fed with the same sounds.
test.each([
  ["a voice", voice, [-0.008293, 0.012963, 0.008548, -0.00385, -0.002772, 0.023249, -0.000749, -0.008968, 0.01266, 0.011518, -0.003171, -0.014745, 0.021469]],
  ["a whistle", whistle, [0.000456, 0.006252, -0.003239, -0.004811, 0.00538, 0.002416, -0.006457, 0.000463, 0.006259, -0.003339, -0.004809, 0.006936, -0.002348]],
  ["a p", plop, [0, 0, -0.000499, 0.001521, 0.033513, 0, 0, 0, 0, 0, 0, 0, 0]],
])("%s makes the same ripples as in the apps", (_, sound, expected) => {
  const heights = heightsOf(sound).filter((_, at) => at % 5 === 0);
  expect(heights).toHaveLength(expected.length);
  for (const [at, height] of heights.entries()) expect(height).toBeCloseTo(expected[at]!, 5);
});

test("silence leaves the skin at rest, and a whistle makes finer rings than a voice", () => {
  expect(heightsOf(silence).every((height) => height === 0)).toBe(true);
  expect(crossings(heightsOf(whistle))).toBeGreaterThan(2 * crossings(heightsOf(voice)));
  expect(Math.max(...heightsOf(voice).map(Math.abs))).toBeLessThan(spec.play.voice.low.height);
});

test("a ripple runs from the edge to the middle", () => {
  const highest = (time: number) => {
    const heights = heightsOf(plop, time);
    return heights.indexOf(Math.max(...heights)) / (steps - 1);
  };
  // Heard at 0.6 s and shown a bit later.
  expect(highest(0.8)).toBeLessThan(0.2);
  expect(highest(1.1)).toBeGreaterThan(0.35);
  expect(highest(1.4)).toBeGreaterThan(0.7);
});

test("a quiet room and the first sound after a long pause write no more than was heard", () => {
  const ears = new OrbVoice();
  const heights = new Float32Array(steps);
  hear(ears, () => 0.01);
  ears.heights(1, heights);
  expect(heights.every((height) => height === 0)).toBe(true);
  ears.hear([], 1, 1.5);
  const hum = waveOf(voice, 1);
  ears.hear(hum, 0.5, 3600);
  ears.heights(3600 + delay, heights);
  expect(heights.slice(0, 3).some((height) => height !== 0)).toBe(true);
  expect(heights.slice(8).every((height) => height === 0)).toBe(true);
});

test("it's alive while the microphone is on, and until the last ripple has run out", () => {
  const play = new OrbPlay();
  expect(play.life(0)).toBeNull();
  hear(play, voice);
  const life = play.life(1)!;
  expect(life).toHaveLength(88);
  expect(life.slice(0, steps).some((height) => height !== 0)).toBe(true);
  // No finger touches it.
  expect(life.slice(steps).every((value) => value === 0)).toBe(true);
  expect(play.life(1 + travel)).toBe(life);
  expect(play.life(1.01 + travel + delay)).toBeNull();
  hear(play, silence, 40, 41);
  expect(play.life(41 / CALLS_A_SECOND)!.every((height) => height === 0)).toBe(true);
});
