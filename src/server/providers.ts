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
  /** Takes a list of names, to spell them right when it hears them. */
  takesVocabulary: boolean;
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
    takesVocabulary: false,
  },
  xai: {
    id: "xai",
    name: "Grok Voice",
    keyLabel: "Grok (xAI) API key",
    model: grokVoiceLatest,
    defaultVoice: "eve",
    speaksVerbatim: true,
    callsTools: true,
    takesVocabulary: true,
  },
  meta: {
    id: "meta",
    name: "Meta Muse Realtime Voice",
    keyLabel: "Meta Model API key",
    model: museRealtimeVoice,
    defaultVoice: "jade",
    speaksVerbatim: false,
    callsTools: false,
    takesVocabulary: false,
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
