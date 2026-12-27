// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { playSample } from "../src/client/sample-player.ts";

function devices(response: Response) {
  const played: number[][] = [];
  const context = {
    currentTime: 0,
    destination: {},
    resume: async () => undefined,
    close: vi.fn(async () => undefined),
    createBuffer: (_channels: number, length: number) => {
      const data = new Float32Array(length);
      played.push(data as unknown as number[]);
      return { duration: 0, getChannelData: () => data };
    },
    createGain: () => ({
      gain: {
        cancelScheduledValues: () => undefined,
        setValueAtTime: () => undefined,
        linearRampToValueAtTime: () => undefined,
      },
      connect: () => undefined,
    }),
    createBufferSource: () => ({ connect: () => undefined, start: () => undefined, onended: null }),
  };
  return { played, context, openAudioContext: () => context as never, fetch: vi.fn(async () => response) };
}

test("plays samples that the network split in the middle", async () => {
  const body = new ReadableStream({
    start(controller) {
      for (const part of [[0, 64, 0], [32], [0, 16]]) controller.enqueue(new Uint8Array(part));
      controller.close();
    },
  });
  const fake = devices(new Response(body));
  const started = vi.fn();
  await playSample({ provider: "xai", voice: "eve" }, new AbortController().signal, started, fake);
  expect(fake.played.flatMap((block) => [...block])).toEqual([0.5, 0.25, 0.125]);
  expect(started).toHaveBeenCalledTimes(1);
  expect(fake.context.close).toHaveBeenCalled();
});

test("says why a sample cannot be played", async () => {
  const fake = devices(Response.json({ message: "Add your key." }, { status: 409 }));
  const play = playSample({ provider: "xai", voice: "eve" }, new AbortController().signal, () => {}, fake);
  await expect(play).rejects.toThrow("Add your key.");
  expect(fake.context.close).toHaveBeenCalled();
});
