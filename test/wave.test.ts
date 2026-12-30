import { expect, test } from "vitest";
import { Wave, WAVE_STEPS } from "../src/client/wave.ts";

const pcm = (samples: number[]) => new Int16Array(samples).buffer;
const SILENCE = Array<number>(WAVE_STEPS).fill(0);

test("each step is the sample farthest from 0 with its sign, oldest first", () => {
  const wave = new Wave();
  // 30 samples to a step, over two blocks: one sample stands out, below 0 in every other step.
  const samples = Array.from({ length: 960 }, (_, at) => {
    const step = Math.floor(at / 30);
    if (at % 30 === 17) return (step % 2 === 0 ? 1 : -1) * (step + 1) * 1000;
    return at % 2 === 0 ? 100 : -100;
  });
  wave.push(pcm(samples.slice(0, 500)));
  wave.push(pcm(samples.slice(500)));
  expect(wave.take()).toEqual(SILENCE.map((_, step) => ((step % 2 === 0 ? 1 : -1) * (step + 1) * 1000) / 32768));
});

test("stays from -1 to 1, and is silent when nothing came since", () => {
  const wave = new Wave();
  expect(wave.take()).toEqual(SILENCE);
  wave.push(pcm(Array.from({ length: 64 }, (_, at) => (at < 32 ? -32768 : 32767))));
  const loud = wave.take();
  expect(loud).toHaveLength(32);
  expect(Math.min(...loud)).toBe(-1);
  expect(Math.max(...loud)).toBeCloseTo(1, 4);
  expect(Math.max(...loud)).toBeLessThanOrEqual(1);
  expect(wave.take()).toEqual(SILENCE);
});

test("puts zeros before fewer samples than steps", () => {
  const wave = new Wave();
  wave.push(pcm([8192, -16384]));
  expect(wave.take()).toEqual([...SILENCE.slice(2), 0.25, -0.5]);
});

test("keeps the latest 200 ms, and forgets them when cleared", () => {
  const wave = new Wave();
  wave.push(pcm(Array<number>(960).fill(32767)));
  // Ends in the middle of a block, so that the ring begins anew within one.
  for (let block = 0; block < 7; block += 1) wave.push(pcm(Array<number>(700).fill((block + 1) * 1024)));
  const kept = wave.take();
  expect(kept[0]).toBe(1 / 32);
  expect(kept.at(-1)).toBe(7 / 32);
  expect(kept).toEqual([...kept].sort((a, b) => a - b));
  wave.push(pcm(Array.from({ length: 6000 }, (_, at) => (at < 1200 ? 32767 : 1024))));
  expect(wave.take()).toEqual(SILENCE.map(() => 1 / 32));
  wave.push(pcm([1024]));
  wave.clear();
  expect(wave.take()).toEqual(SILENCE);
});
