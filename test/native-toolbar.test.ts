// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { nativeToolbar, showInToolbar } from "../src/client/native-toolbar.ts";
import { VoiceClient } from "../src/client/voice-client.ts";

type Toolbar = NonNullable<ReturnType<typeof nativeToolbar>>;
type Item = Parameters<Toolbar["set"]>[1];

function openInApp() {
  const items = new Map<string, Item>();
  const toolbar: Toolbar = {
    set(id, item) {
      items.set(id, item);
      return () => items.delete(id);
    },
    setLevel: vi.fn(),
  };
  vi.stubGlobal("bb", { native: { toolbar } });
  return items;
}

afterEach(() => vi.unstubAllGlobals());

test("a browser keeps the button on the page", () => {
  expect(nativeToolbar()).toBeNull();
  expect(showInToolbar(new VoiceClient(), { phase: "idle", muted: false })).toBeUndefined();
  vi.stubGlobal("bb", { native: {} });
  expect(nativeToolbar()).toBeNull();
});

test("an app's toolbar has the button for what a press does next", () => {
  const items = openInApp();
  const voice = new VoiceClient();
  const toggle = vi.spyOn(voice, "toggle").mockReturnValue();
  const stop = vi.spyOn(voice, "stop").mockReturnValue();

  showInToolbar(voice, { phase: "idle", muted: false });
  expect(items.get("voice")).toMatchObject({ title: "Talk to DoubbleV" });
  expect(items.get("voice")?.menu).toBeUndefined();
  items.get("voice")?.onSelect(null);
  expect(toggle).toHaveBeenCalledTimes(1);

  showInToolbar(voice, { phase: "connecting", muted: false });
  expect(items.get("voice")).toMatchObject({ title: "Mute", isOn: true });
  const remove = showInToolbar(voice, { phase: "live", muted: true });
  expect(items.get("voice")).toMatchObject({ title: "Unmute", isOn: false });

  const [hangUp] = items.get("voice")?.menu ?? [];
  expect(hangUp).toMatchObject({ title: "Hang up", isDestructive: true });
  items.get("voice")?.onSelect(hangUp?.id ?? null);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(toggle).toHaveBeenCalledTimes(1);

  remove?.();
  expect(items.size).toBe(0);
});
