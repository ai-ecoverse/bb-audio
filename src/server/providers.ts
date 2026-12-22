import { connectRealtime, type RealtimeModel, type RealtimeSession } from "@ai-ecoverse/pi-audio";
import { museRealtimeVoice, registerMetaRealtime } from "@ai-ecoverse/pi-audio/meta-realtime";
import { gptLive12, registerOpenAILive } from "@ai-ecoverse/pi-audio/openai-live";
import { grokVoiceLatest, registerXaiRealtime } from "@ai-ecoverse/pi-audio/xai";

export const PROVIDERS = ["openai", "xai", "meta"] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export interface VoiceProvider {
  id: ProviderId;
  name: string;
  keyLabel: string;
  model: RealtimeModel<string>;
  defaultVoice: string;
  /** Text given to `inject` is spoken word for word, so news to paraphrase goes in as text. */
  speaksVerbatim: boolean;
  /** The model that speaks also calls the tools, instead of a second one behind it. */
  callsTools: boolean;
}

export const providers: Record<ProviderId, VoiceProvider> = {
  openai: {
    id: "openai",
    name: "OpenAI GPT-Live",
    keyLabel: "OpenAI API key",
    model: gptLive12,
    defaultVoice: "marin",
    speaksVerbatim: false,
    callsTools: false,
  },
  xai: {
    id: "xai",
    name: "Grok Voice",
    keyLabel: "Grok (xAI) API key",
    model: grokVoiceLatest,
    defaultVoice: "eve",
    speaksVerbatim: true,
    callsTools: true,
  },
  meta: {
    id: "meta",
    name: "Meta Muse Realtime Voice",
    keyLabel: "Meta Model API key",
    model: museRealtimeVoice,
    defaultVoice: "jade",
    speaksVerbatim: false,
    callsTools: false,
  },
};

export type Connect = (
  provider: VoiceProvider,
  context: Parameters<typeof connectRealtime>[1],
  apiKey: string,
  /** For the model that calls the tools, where that is not the one that speaks. */
  backendInstructions: string,
) => Promise<RealtimeSession>;

/** The adapters read this when a session opens; only one conversation runs at a time. */
const delegate = { instructions: "" };

/** Register the three adapters; the returned function removes them again. */
export function registerProviders(): () => void {
  const unregister = [
    registerOpenAILive({ settleMs: 2000, speechEagerness: "low", delegate }),
    registerXaiRealtime(),
    registerMetaRealtime({ delegate }),
  ];
  return () => {
    for (const remove of unregister) remove();
  };
}

export const connectProvider: Connect = (provider, context, apiKey, backendInstructions) => {
  delegate.instructions = backendInstructions;
  return connectRealtime(provider.model, context, { apiKey });
};

/** Voices for a settings select: ids in catalog order, with the language each was made for. */
export function voiceOptions(provider: VoiceProvider): {
  options: [string, ...string[]];
  labels: Record<string, string>;
} {
  const names = new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" });
  const labels: Record<string, string> = {};
  for (const voice of provider.model.voices) {
    const title = voice.name.charAt(0).toUpperCase() + voice.name.slice(1);
    const languages = (voice.languages ?? []).map((code) => names.of(code) ?? code);
    labels[voice.id] = languages.length > 0 ? `${title}, ${languages.join(", ")}` : title;
  }
  const others = Object.keys(labels).filter((id) => id !== provider.defaultVoice);
  return { options: [provider.defaultVoice, ...others], labels };
}
