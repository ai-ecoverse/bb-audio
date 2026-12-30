import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { VoiceClient, VoiceState } from "../src/client/voice-client.ts";

export const LIVE = { phase: "live", muted: false, thinking: false } as const;

/** Has the page's one conversation say what a test wants, and returns how to change it. */
export function fakeTalk(voice: VoiceClient, first: Partial<VoiceState>) {
  let state: VoiceState = { ...voice.state(), ...first };
  const listeners = new Set<() => void>();
  vi.spyOn(voice, "state").mockImplementation(() => state);
  vi.spyOn(voice, "subscribe").mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  return (next: Partial<VoiceState>) =>
    act(async () => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    });
}
