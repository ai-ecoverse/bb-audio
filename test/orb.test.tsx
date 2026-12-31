// @vitest-environment jsdom
import { installTestPluginRuntime, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { orbState, statusText } from "../src/client/orb-state.ts";
import signs from "../src/client/orb/signs.ts";
import stills from "../src/client/orb/stills.ts";
import type { VoiceState } from "../src/client/voice-client.ts";
import { orbModules } from "../scripts/orb-modules.mjs";
import { fakeTalk, LIVE } from "./fake-talk.ts";

installTestPluginRuntime();
const { voice, VoiceOverlay } = await import("../src/client/overlay.tsx");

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
let now: number;
let change: ReturnType<typeof fakeTalk>;

/** Lets the time pass, a frame every 16 ms. */
const play = (ms: number) =>
  act(async () => {
    for (const end = now + ms; now < end; ) {
      now += 16;
      const due = [...frames.values()];
      frames.clear();
      for (const draw of due) draw(now);
    }
  });

/** WebGL that accepts everything, and says which numbers the shader has. */
function fakeWebGl() {
  const loseContext = vi.fn();
  const given: Record<string, unknown> = {};
  const known = {
    getUniformLocation: (_program: unknown, name: string) => name,
    uniform1f: (name: string, value: number) => void (given[name] = value),
    uniform4fv: (name: string, values: Float32Array) => void (given[name] = [...values]),
  };
  const gl = new Proxy(known as Record<string, unknown>, {
    get: (known, name: string) => known[name] ?? (() => (name === "getExtension" ? { loseContext } : true)),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(gl as never);
  return { loseContext, given };
}

function setHidden(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}

const picture = () => document.querySelector("img")?.getAttribute("src");

beforeEach(() => {
  let id = 0;
  now = 1000;
  frames.clear();
  change = fakeTalk(voice, { phase: "idle" });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
    id += 1;
    frames.set(id, draw);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = async (first: Partial<VoiceState> = LIVE) => {
  renderSlot({ component: VoiceOverlay }, {});
  await change(first);
};

test("draws while a talk is open and the page is visible, and only then", async () => {
  const { loseContext } = fakeWebGl();
  await show({ phase: "idle" });
  expect(document.querySelector("canvas")).toBeNull();
  expect(picture()).toBe(signs["sign-day"]);
  expect(frames.size).toBe(0);

  await change({ phase: "live" });
  expect(document.querySelectorAll("canvas")).toHaveLength(1);
  expect(frames.size).toBeGreaterThan(0);

  setHidden(true);
  expect(frames.size).toBe(0);
  setHidden(false);
  expect(frames.size).toBeGreaterThan(0);

  await change({ phase: "idle" });
  await play(300);
  expect(document.querySelectorAll("canvas")).toHaveLength(1);
  await play(200);
  expect(document.querySelector("canvas")).toBeNull();
  expect(picture()).toBe(signs["sign-day"]);
  expect(frames.size).toBe(0);
  expect(loseContext).toHaveBeenCalledTimes(2);
});

test("leaves at once when the talk ends or the page hides where nobody sees it", async () => {
  fakeWebGl();
  await show();
  setHidden(true);
  await change({ phase: "idle" });
  expect(picture()).toBe(signs["sign-day"]);

  setHidden(false);
  await change({ phase: "live" });
  await change({ phase: "idle" });
  setHidden(true);
  await vi.waitFor(() => expect(picture()).toBe(signs["sign-day"]));
  expect(document.querySelector("canvas")).toBeNull();
});

test("shows a picture of the state where the orb cannot be drawn", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  await show();
  await vi.waitFor(() => expect(picture()).toBe(stills["listening-day"]));
  await change({ thinking: true });
  expect(picture()).toBe(stills["working-day"]);
  act(() => document.documentElement.classList.add("dark"));
  await vi.waitFor(() => expect(picture()).toBe(stills["working-night"]));
  await change({ phase: "idle" });
  expect(picture()).toBe(signs["sign-night"]);
  document.documentElement.classList.remove("dark");
});

test("shows the picture when the browser takes the drawing away", async () => {
  fakeWebGl();
  await show();
  act(() => void document.querySelector("canvas")!.dispatchEvent(new Event("webglcontextlost")));
  await vi.waitFor(() => expect(picture()).toBe(stills["listening-day"]));
  expect(document.querySelector("canvas")).toBeNull();
});

test("mutes and hangs up with the buttons at the right", async () => {
  fakeWebGl();
  const toggle = vi.spyOn(voice, "toggle").mockReturnValue();
  const stop = vi.spyOn(voice, "stop").mockReturnValue();
  await show();
  expect(screen.getByRole("region", { name: "Voice conversation" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Listening");
  screen.getByRole("button", { name: "Mute", pressed: false }).click();
  expect(toggle).toHaveBeenCalledOnce();
  await change({ muted: true });
  expect(screen.getByRole("status").textContent).toBe("Muted");
  expect(screen.getByRole("button", { name: "Unmute", pressed: true })).toBeTruthy();
  screen.getByRole("button", { name: "Hang up" }).click();
  expect(stop).toHaveBeenCalledOnce();
});

/** Syllables, as the microphone's wave has them. */
const syllable = () => Array.from({ length: 32 }, (_, at) => 0.5 * Math.sin(at * 1.3) * Math.sin(at / 10));
const isRippled = (lives: unknown) => (lives as number[]).some((height) => height !== 0);

test("the user's voice ripples the orb while it listens, and nothing else does", async () => {
  const { given } = fakeWebGl();
  const takeWave = vi.spyOn(voice, "takeWave").mockImplementation(syllable);
  vi.spyOn(voice, "levels").mockReturnValue({ input: 0.5, output: 0 });
  await show();
  await play(600);
  expect(given.alive).toBe(1);
  expect(isRippled(given.lives)).toBe(true);
  // Never asked twice for the same 40 ms of the microphone.
  expect(takeWave.mock.calls.length).toBeLessThan(600 / 40);
  expect(takeWave.mock.calls.length).toBeGreaterThan(600 / 100);

  await change({ thinking: true });
  await play(600);
  expect(given.alive).toBe(0);

  await change({ thinking: false });
  takeWave.mockReturnValue(Array(32).fill(0));
  vi.mocked(voice.levels).mockReturnValue({ input: 0, output: 0 });
  await play(1600);
  expect(given.alive).toBe(1);
  expect(isRippled(given.lives)).toBe(false);
});

test("ripples run out while it melts into the muted one, which draws no more", async () => {
  const { given } = fakeWebGl();
  const takeWave = vi.spyOn(voice, "takeWave").mockImplementation(syllable);
  await show();
  await play(600);
  takeWave.mockReturnValue(undefined);
  await change({ muted: true });
  await play(100);
  expect(given.alive).toBe(1);
  await play(600);
  expect(given.alive).toBe(0);
  takeWave.mockClear();
  await play(600);
  expect(takeWave).not.toHaveBeenCalled();
});

test("without the microphone's wave it stays the picture it was", async () => {
  const { given } = fakeWebGl();
  await show();
  await play(600);
  expect(given.alive).toBe(0);
});

test("nothing ripples for whoever asked for less motion", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { given } = fakeWebGl();
  const takeWave = vi.spyOn(voice, "takeWave").mockImplementation(syllable);
  await show();
  await play(600);
  expect(given.alive).toBe(0);
  expect(takeWave).not.toHaveBeenCalled();
});
