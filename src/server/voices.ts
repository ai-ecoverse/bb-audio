import type { RealtimeSession } from "@ai-ecoverse/pi-audio";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SAMPLE_RATE } from "../shared/sample-rate.ts";
import type { Connect, VoiceProvider } from "./providers.ts";
import type { Spent } from "./spending.ts";

export interface Voice {
  id: string;
  name: string;
  /** The language it was made for, or null when it speaks all of them. */
  language: string | null;
}

const languages = new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" });

const capitalized = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** A provider's voices, in the order of its catalog. */
export const voicesOf = (provider: VoiceProvider): Voice[] =>
  provider.model.voices.map(({ id, name, languages: codes = [] }) => ({
    id,
    name: capitalized(name),
    language: codes.length === 0 ? null : codes.map((code) => languages.of(code) ?? code).join(", "),
  }));

/** Ends a sample whose service never says that it is over. */
const QUIET_MS = 4000;
const MAX_MS = 25_000;
/** GPT-Live keeps time by the microphone, so without one it would never speak. */
const SILENCE_MS = 40;
const SILENCE = {
  data: new Uint8Array((SAMPLE_RATE / 1000) * SILENCE_MS * 2),
  format: { encoding: "pcm16", sampleRate: SAMPLE_RATE, channels: 1 },
  timestamp: 0,
} as const;

const sampleText = ({ name }: Voice): string =>
  `Hello, I'm ${name}. This is how I sound when we talk in bb.`;

/** Lets one voice introduce itself, and passes on what can be heard as it is spoken. */
export async function speakSample(
  connect: Connect,
  provider: VoiceProvider,
  voice: Voice,
  apiKey: string,
  onAudio: (pcm: Uint8Array) => void,
  signal: AbortSignal,
): Promise<{ spent: Spent; whole: boolean }> {
  const text = sampleText(voice);
  const translated =
    voice.language === null || voice.language.startsWith("English") ? "" : `, translated into ${voice.language}`;
  const instructions = `You record a short voice sample. Say this and nothing else${translated}, in a friendly, natural tone: "${text}"`;
  const context = { instructions, voice: voice.id, tools: [], history: [] };
  const session = await connect(provider, context, apiKey, instructions);
  let failure: string | undefined;
  let spoke = false;
  let whole = false;
  let startedAt: number | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let microphone: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(microphone);
    void session.close().catch(() => undefined);
  };
  const limit = setTimeout(stop, MAX_MS);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  try {
    for await (const event of session) {
      if (event.type === "session_start") {
        startedAt = Date.now();
        microphone = setInterval(() => session.appendAudio(SILENCE), SILENCE_MS);
        ask(session, provider, text);
      } else if (event.type === "error") failure ??= event.error;
      else if (event.type === "response_done" && spoke) {
        whole = true;
        break;
      } else if (event.type === "output_audio" && event.chunk.data.some((byte) => byte !== 0)) {
        spoke = true;
        onAudio(event.chunk.data);
        clearTimeout(quiet);
        quiet = setTimeout(() => {
          whole = true;
          stop();
        }, QUIET_MS);
      }
    }
  } finally {
    clearTimeout(limit);
    clearTimeout(quiet);
    signal.removeEventListener("abort", stop);
    stop();
  }
  if (!spoke && !signal.aborted) throw new Error(failure ?? "The voice service sent no audio.");
  const { usage } = await session.close();
  const seconds = startedAt === undefined ? 0 : (Date.now() - startedAt) / 1000;
  return { spent: { seconds, cost: usage.cost.total }, whole };
}

function ask(session: RealtimeSession, provider: VoiceProvider, text: string): void {
  if (provider.speaksVerbatim) session.inject(text, "when_idle");
  else session.sendText("Record the sample now.");
}

/** Samples already paid for, one file of PCM each. */
export function sampleCache(directory: string) {
  const folder = join(directory, "voice-samples");
  const file = (provider: VoiceProvider, voice: Voice) =>
    join(folder, `${provider.id}-${encodeURIComponent(voice.id)}.pcm`);
  return {
    read: (provider: VoiceProvider, voice: Voice): Promise<Uint8Array | undefined> =>
      readFile(file(provider, voice)).catch(() => undefined),
    async write(provider: VoiceProvider, voice: Voice, pcm: Uint8Array): Promise<void> {
      await mkdir(folder, { recursive: true });
      const partial = `${file(provider, voice)}.${process.pid}.${Date.now()}`;
      await writeFile(partial, pcm);
      await rename(partial, file(provider, voice));
    },
  };
}

/** Answers with raw PCM as it is spoken, and keeps a finished sample for the next time. */
export function sampleResponder(
  connect: Connect,
  directory: () => string,
  onSpent: (provider: VoiceProvider, spent: Spent) => void,
) {
  let current: AbortController | undefined;
  const headers = { "content-type": "application/octet-stream", "cache-control": "no-store" };
  return {
    async respond(provider: VoiceProvider, voice: Voice, apiKey: string): Promise<Response> {
      const cache = sampleCache(directory());
      const kept = await cache.read(provider, voice);
      if (kept !== undefined) return new Response(new Uint8Array(kept), { headers });

      current?.abort();
      const abort = new AbortController();
      current = abort;
      const chunks: Uint8Array[] = [];
      let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => void (sink = controller),
        cancel: () => abort.abort(),
      });
      const heard = Promise.withResolvers<void>();
      const spoken = speakSample(
        connect,
        provider,
        voice,
        apiKey,
        (pcm) => {
          chunks.push(pcm);
          if (!abort.signal.aborted) sink?.enqueue(pcm);
          heard.resolve();
        },
        abort.signal,
      ).then(async ({ spent, whole }) => {
        onSpent(provider, spent);
        if (abort.signal.aborted) throw new Error("Another sample was asked for.");
        if (whole) await cache.write(provider, voice, Buffer.concat(chunks)).catch(() => undefined);
      });
      spoken.then(
        () => sink?.close(),
        (error) => {
          try {
            sink?.error(error);
          } catch {
            // The page has already gone.
          }
        },
      );
      await Promise.race([heard.promise, spoken]);
      return new Response(body, { headers });
    },
    stop: () => current?.abort(),
  };
}
