import type { OrbState } from "./orb/orb.js";
import type { VoiceState } from "./voice-client.ts";

type Talk = Pick<VoiceState, "phase" | "muted" | "thinking">;

/** What the orb shows of an open talk when several things are true at once. */
export function orbState({ phase, muted, thinking }: Talk, isSpeaking: boolean): Exclude<OrbState, "over"> {
  if (phase !== "live") return "connecting";
  if (isSpeaking) return "speaking";
  if (thinking) return "working";
  return muted ? "muted" : "listening";
}

const WORDS = { listening: "Listening", working: "Working", speaking: "Speaking", muted: "Muted" };

/** The word next to the orb, which always says what the orb shows. */
export function statusText(talk: Talk, isSpeaking: boolean): string {
  const state = orbState(talk, isSpeaking);
  if (state !== "connecting") return WORDS[state];
  return talk.phase === "reconnecting" ? "Reconnecting…" : "Connecting…";
}
