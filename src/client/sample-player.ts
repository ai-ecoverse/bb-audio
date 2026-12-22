import { openAudioContext, Speaker } from "./audio.ts";

export interface SampleDevices {
  openAudioContext(): AudioContext;
  fetch: typeof fetch;
}

const browser: SampleDevices = { openAudioContext, fetch: (...args) => fetch(...args) };

/** Plays one voice sample while it is still being spoken. Call it from a click: phones insist. */
export async function playSample(
  choice: { provider: string; voice: string },
  signal: AbortSignal,
  onStart: () => void,
  devices: SampleDevices = browser,
): Promise<void> {
  const context = devices.openAudioContext();
  try {
    void context.resume();
    const response = await devices.fetch("/api/v1/plugins/audio/http/sample", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(choice),
      signal,
    });
    if (!response.ok || response.body === null) {
      const problem = (await response.json().catch(() => null)) as { message?: string } | null;
      throw new Error(problem?.message ?? "The sample could not be played.");
    }
    const speaker = new Speaker(context);
    const reader = response.body.getReader();
    let odd = new Uint8Array(0);
    let started = false;
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      // The network splits anywhere, a sample is two bytes.
      const bytes = new Uint8Array(odd.length + read.value.length);
      bytes.set(odd);
      bytes.set(read.value, odd.length);
      const even = bytes.length - (bytes.length % 2);
      odd = bytes.slice(even);
      speaker.play(bytes.slice(0, even).buffer);
      if (!started) onStart();
      started = true;
    }
    await quiet(speaker.remaining() * 1000, signal);
  } finally {
    await context.close();
  }
}

const quiet = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });
