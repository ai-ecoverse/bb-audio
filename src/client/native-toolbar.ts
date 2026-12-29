import type { VoiceClient, VoiceState } from "./voice-client.ts";

const ITEM = "voice";
const HANG_UP = "hang-up";

interface ToolbarChoice {
  id: string;
  title: string;
  /** One of Apple's SF Symbols. */
  symbol?: string;
  isDestructive?: boolean;
}

interface ToolbarItem {
  title: string;
  symbol?: string;
  /** One of bb's icons, for a system without the symbol. */
  icon?: string;
  isOn?: boolean;
  /** What holding the button offers. */
  menu?: ToolbarChoice[];
  /** Gets the id of a choice from the menu, or null for the button itself. */
  onSelect(choice: string | null): void;
}

/** The toolbar of an app that shows bb in a web view, such as bb Vision. */
interface NativeToolbar {
  set(id: string, item: ToolbarItem): () => void;
  setLevel(id: string, level: number): void;
}

/** Null in a browser, and in an app without a toolbar for plugins. */
export function nativeToolbar(): NativeToolbar | null {
  const { bb } = window as { bb?: { native?: { toolbar?: NativeToolbar } } };
  return bb?.native?.toolbar ?? null;
}

function voiceItem(voice: VoiceClient, live: boolean, muted: boolean): ToolbarItem {
  const onSelect = (choice: string | null) => (choice === HANG_UP ? voice.stop() : voice.toggle());
  if (!live) return { title: "Talk to DoubbleV", symbol: "waveform", icon: "Mic", onSelect };
  return {
    title: muted ? "Unmute" : "Mute",
    symbol: muted ? "mic.slash.fill" : "mic.and.signal.meter.fill",
    icon: "Mic",
    isOn: !muted,
    menu: [{ id: HANG_UP, title: "Hang up", symbol: "phone.down.fill", isDestructive: true }],
    onSelect,
  };
}

/** Shows the talk and mute button in the app's toolbar, and returns how to take it away. */
export function showInToolbar(voice: VoiceClient, { phase, muted }: Pick<VoiceState, "phase" | "muted">) {
  return nativeToolbar()?.set(ITEM, voiceItem(voice, phase !== "idle", muted));
}

export function showLevelInToolbar(level: number): void {
  nativeToolbar()?.setLevel(ITEM, level);
}
