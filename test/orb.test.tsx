// @vitest-environment jsdom
import { installTestPluginRuntime, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { orbState, statusText } from "../src/client/orb-state.ts";
import stills from "../src/client/orb/stills.ts";
import type { VoiceState } from "../src/client/voice-client.ts";
import { orbModules } from "../scripts/orb-modules.mjs";

installTestPluginRuntime();
const { voice, VoiceOverlay } = await import("../src/client/overlay.tsx");

const LIVE = { phase: "live", muted: false, thinking: false } as const;

test("the orb shows one thing at a time, and the word says the same", () => {
  const all = { muted: true, thinking: true };
  const shown = (talk: Partial<VoiceState>, isSpeaking = false) => {
    const state = { ...LIVE, ...talk };
    return [orbState(state, isSpeaking), statusText(state, isSpeaking)];
  };
  expect(shown({ ...all, phase: "connecting" }, true)).toEqual(["connecting", "Connecting…"]);
  expect(shown({ ...all, phase: "reconnecting" }, true)).toEqual(["connecting", "Reconnecting…"]);
  expect(shown(all, true)).toEqual(["speaking", "Speaking"]);
  expect(shown(all)).toEqual(["working", "Working"]);
  expect(shown({ muted: true })).toEqual(["muted", "Muted"]);
  expect(shown({})).toEqual(["listening", "Listening"]);
});

test("the generated modules hold the shader and the pictures as they are", () => {
  for (const [name, text] of Object.entries(orbModules())) {
    expect(readFileSync(`src/client/orb/${name}`, "utf8") === text, `run node scripts/orb-modules.mjs: ${name}`).toBe(true);
  }
});

/** The frames asked for and not yet drawn. */
const frames = new Map<number, FrameRequestCallback>();
let state: VoiceState;
let listeners: Set<() => void>;

/** WebGL that accepts everything. */
function fakeWebGl() {
  const loseContext = vi.fn();
  const gl = new Proxy({} as Record<string, unknown>, {
    get: (known, name: string) => known[name] ?? (() => (name === "getExtension" ? { loseContext } : true)),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(gl as never);
  return { loseContext };
}

const change = (next: Partial<VoiceState>) =>
  act(() => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  });

function setHidden(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}

const picture = () => document.querySelector("img")?.getAttribute("src");

beforeEach(() => {
  let id = 0;
  frames.clear();
  listeners = new Set();
  state = { ...voice.state(), ...LIVE };
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
    id += 1;
    frames.set(id, draw);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(voice, "state").mockImplementation(() => state);
  vi.spyOn(voice, "subscribe").mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = () => renderSlot({ component: VoiceOverlay }, {});

test("draws while a talk is open and the page is visible, and only then", () => {
  const { loseContext } = fakeWebGl();
  state = { ...state, phase: "idle" };
  show();
  expect(document.querySelector("canvas")).toBeNull();
  expect(frames.size).toBe(0);

  change({ phase: "live" });
  expect(document.querySelectorAll("canvas")).toHaveLength(1);
  expect(frames.size).toBeGreaterThan(0);

  setHidden(true);
  expect(frames.size).toBe(0);
  setHidden(false);
  expect(frames.size).toBeGreaterThan(0);

  change({ phase: "idle" });
  expect(document.querySelector("canvas")).toBeNull();
  expect(frames.size).toBe(0);
  expect(loseContext).toHaveBeenCalledTimes(2);
});

test("shows a picture of the state where the orb cannot be drawn", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  show();
  await vi.waitFor(() => expect(picture()).toBe(stills["listening-day"]));
  change({ thinking: true });
  expect(picture()).toBe(stills["working-day"]);
  act(() => document.documentElement.classList.add("dark"));
  await vi.waitFor(() => expect(picture()).toBe(stills["working-night"]));
  document.documentElement.classList.remove("dark");
});

test("shows the picture when the browser takes the drawing away", async () => {
  fakeWebGl();
  show();
  act(() => void document.querySelector("canvas")!.dispatchEvent(new Event("webglcontextlost")));
  await vi.waitFor(() => expect(picture()).toBe(stills["listening-day"]));
  expect(document.querySelector("canvas")).toBeNull();
});

test("mutes and hangs up with the buttons at the right", () => {
  fakeWebGl();
  const toggle = vi.spyOn(voice, "toggle").mockReturnValue();
  const stop = vi.spyOn(voice, "stop").mockReturnValue();
  show();
  expect(screen.getByRole("region", { name: "Voice conversation" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Listening");
  screen.getByRole("button", { name: "Mute", pressed: false }).click();
  expect(toggle).toHaveBeenCalledOnce();
  change({ muted: true });
  expect(screen.getByRole("status").textContent).toBe("Muted");
  expect(screen.getByRole("button", { name: "Unmute", pressed: true })).toBeTruthy();
  screen.getByRole("button", { name: "Hang up" }).click();
  expect(stop).toHaveBeenCalledOnce();
});
