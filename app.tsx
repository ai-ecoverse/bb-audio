import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { TOGGLE_COMMAND, voice, VoiceOverlay } from "./src/client/overlay.tsx";
import { MemorySettings, SpendingSettings, VoiceSettings } from "./src/client/settings.tsx";

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "voice", component: VoiceOverlay });
  app.slots.settingsSection({ id: "voice", title: "Voice", component: VoiceSettings });
  app.slots.settingsSection({
    id: "spending",
    title: "Spending",
    description: "At list prices. The bill can differ.",
    component: SpendingSettings,
  });
  app.slots.settingsSection({ id: "memory", title: "Talking to DoubbleV", component: MemorySettings });
  app.commands.register({
    id: TOGGLE_COMMAND,
    title: "Talk to DoubbleV, or mute and unmute",
    defaultShortcut: { key: "v", alt: true },
    run: () => voice.toggle(),
  });
  app.commands.register({
    id: "hang-up",
    title: "Hang up the voice conversation",
    isAvailable: () => voice.state().phase !== "idle",
    run: () => voice.stop(),
  });
});
