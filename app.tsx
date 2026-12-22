import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { TOGGLE_COMMAND, voice, VoiceOverlay } from "./src/client/overlay.tsx";
import { MemorySettings, SpendingSettings, VoiceSettings } from "./src/client/settings.tsx";

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "voice", component: VoiceOverlay });
  app.slots.settingsSection({ id: "voice", title: "Voice", component: VoiceSettings });
  app.slots.settingsSection({
    id: "spending",
    title: "Spending",
    description: "Calls and voice samples, at the providers' list prices. Your provider's bill is what counts.",
    component: SpendingSettings,
  });
  app.slots.settingsSection({ id: "memory", title: "Talking to bb", component: MemorySettings });
  app.commands.register({
    id: TOGGLE_COMMAND,
    title: "Talk to bb, or mute and unmute",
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
