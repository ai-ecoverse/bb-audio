// @vitest-environment jsdom
import { installTestPluginRuntime, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Orb } from "../src/client/orb/orb.js";
import signs from "../src/client/orb/signs.ts";
import type { VoiceState } from "../src/client/voice-client.ts";
import type { Cover } from "../src/server/covers.ts";
import { fakeTalk, LIVE } from "./fake-talk.ts";

/** An orb that draws nothing, and whose way back ends when the test says so. */
function fakeOrb(options: { isHere?: boolean; state?: string; subject?: unknown }) {
  let settle = () => {};
  const go = () => {
    settle();
    return new Promise<void>((done) => {
      settle = done;
    });
  };
  return {
    options,
    set: vi.fn<Orb["set"]>(),
    mirror: vi.fn<Orb["mirror"]>(),
    arrive: vi.fn(go),
    leave: vi.fn(go),
    stop: vi.fn(() => settle()),
    /** It has got where it was going. */
    settle: () => act(async () => settle()),
  };
}

const { orbs, orbSubject } = vi.hoisted(() => ({
  orbs: [] as ReturnType<typeof fakeOrb>[],
  orbSubject: vi.fn((hue: number, pictures: { src: string }[]) => ({ hue, pictures: pictures.map(({ src }) => src) })),
}));
vi.mock("../src/client/orb/orb.js", () => ({
  mount: (_canvas: unknown, options: object) => {
    orbs.push(fakeOrb(options));
    return orbs.at(-1);
  },
}));
vi.mock("../src/client/orb/orb-subject.js", () => ({ orbSubject }));

installTestPluginRuntime();
const { voice, VoiceOverlay } = await import("../src/client/overlay.tsx");

const PHOTOS: Cover = { hue: 40, pictures: ["/photo?hash=a", "/photo?hash=b"] };
let covers: Record<string, Cover>;
let missing: string[];

beforeEach(() => {
  orbs.length = 0;
  orbSubject.mockClear();
  covers = {};
  missing = [];
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = async () => {
        if (missing.includes(this.src)) throw new Error("no such picture");
      };
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show({ threadId = null, ...first }: Partial<VoiceState> & { threadId?: string | null } = {}) {
  const change = fakeTalk(voice, { phase: "idle", ...first });
  const cover = vi.fn(async ({ threadId }: { threadId: string }) => covers[threadId] ?? null);
  const rendered = renderSlot({ component: VoiceOverlay }, {}, { context: { threadId }, rpc: { cover } as never });
  return { change, cover, rendered };
}

const mirrored = () => orbs[0]!.mirror.mock.lastCall?.[0];
const about = (threadId: string) => ({ subject: { threadId, entryId: null } });
const sign = () => document.querySelector("img")?.getAttribute("src");

test("the orb mirrors the thread on screen until the voice speaks about another", async () => {
  covers = { one: PHOTOS, two: { hue: 200, pictures: [] } };
  const { change } = show({ threadId: "one" });
  await change(LIVE);
  await vi.waitFor(() => expect(mirrored()).toEqual({ hue: 40, pictures: PHOTOS.pictures }));
  await change(about("two"));
  await vi.waitFor(() => expect(mirrored()).toEqual({ hue: 200, pictures: [] }));
  expect(orbs).toHaveLength(1);
});

test("a thread keeps its mirror picture until its cover changes", async () => {
  covers = { kept: PHOTOS, other: { hue: 200, pictures: [] } };
  const { change } = show({ threadId: "kept" });
  await change(LIVE);
  await vi.waitFor(() => expect(mirrored()).toMatchObject({ hue: 40 }));
  const first = mirrored();
  await change(about("other"));
  await vi.waitFor(() => expect(mirrored()).toMatchObject({ hue: 200 }));
  await change({ subject: null });
  await vi.waitFor(() => expect(mirrored()).toBe(first));
  expect(orbSubject).toHaveBeenCalledTimes(2);

  covers.kept = { ...PHOTOS, hue: 41 };
  await change(about("other"));
  await vi.waitFor(() => expect(mirrored()).toMatchObject({ hue: 200 }));
  await change({ subject: null });
  await vi.waitFor(() => expect(mirrored()).toMatchObject({ hue: 41 }));
  expect(orbSubject).toHaveBeenCalledTimes(3);
});

test("a picture that cannot be read is left out, and tried again later", async () => {
  covers = { partly: PHOTOS, other: { hue: 200, pictures: [] } };
  missing = ["/photo?hash=b"];
  const { change } = show({ threadId: "partly" });
  await change(LIVE);
  await vi.waitFor(() => expect(mirrored()).toEqual({ hue: 40, pictures: ["/photo?hash=a"] }));
  missing = [];
  await change(about("other"));
  await vi.waitFor(() => expect(mirrored()).toMatchObject({ hue: 200 }));
  await change({ subject: null });
  await vi.waitFor(() => expect(mirrored()).toEqual({ hue: 40, pictures: PHOTOS.pictures }));
});

test("without the Decisions plugin the orb keeps the icon's colours", async () => {
  const { change, cover } = show({ threadId: "one" });
  expect(cover).not.toHaveBeenCalled();
  await change(LIVE);
  await vi.waitFor(() => expect(cover).toHaveBeenCalledWith({ threadId: "one" }));
  cover.mockRejectedValue(new Error("The server is out of reach."));
  await change(about("two"));
  await vi.waitFor(() => expect(cover).toHaveBeenCalledWith({ threadId: "two" }));
  expect(orbs[0]!.options.subject).toBeNull();
  expect(orbs[0]!.mirror.mock.calls.every(([subject]) => subject === null)).toBe(true);
  expect(orbSubject).not.toHaveBeenCalled();
});

test("the sign turns into the orb and back", async () => {
  const { change } = show();
  expect(sign()).toBe(signs["sign-day"]);
  expect(orbs).toHaveLength(0);

  await change({ phase: "connecting" });
  expect(sign()).toBeUndefined();
  expect(orbs[0]!.options).toMatchObject({ isHere: false, state: "connecting" });
  expect(orbs[0]!.arrive).toHaveBeenCalledOnce();
  // Nothing waits for the film.
  await change({ ...LIVE, thinking: true });
  expect(orbs[0]!.set).toHaveBeenLastCalledWith("working");

  await change({ phase: "idle", thinking: false });
  expect(orbs[0]!.leave).toHaveBeenCalledOnce();
  expect(orbs[0]!.set).toHaveBeenLastCalledWith("working");
  expect(orbs[0]!.stop).not.toHaveBeenCalled();
  expect(document.querySelector("canvas")).not.toBeNull();
  await orbs[0]!.settle();
  expect(orbs[0]!.stop).toHaveBeenCalledOnce();
  expect(document.querySelector("canvas")).toBeNull();
  expect(sign()).toBe(signs["sign-day"]);
});

test("a tap while the orb leaves turns it round", async () => {
  const toggle = vi.spyOn(voice, "toggle").mockReturnValue();
  const { change } = show();
  await change(LIVE);
  await change({ phase: "idle" });
  screen.getByRole("button", { name: "Talk to DoubbleV" }).click();
  expect(toggle).toHaveBeenCalledOnce();

  // Turning round settles the way back, which must not end the new talk's orb.
  await change({ phase: "connecting" });
  expect(orbs).toHaveLength(1);
  expect(orbs[0]!.arrive).toHaveBeenCalledTimes(2);
  await orbs[0]!.settle();
  expect(orbs[0]!.stop).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toBe("Connecting…");

  await change({ phase: "idle" });
  await orbs[0]!.settle();
  expect(orbs[0]!.stop).toHaveBeenCalledOnce();
});

test("says why a talk ended once the control has closed", async () => {
  const { change } = show();
  await change({ phase: "connecting" });
  await change({ phase: "idle", notice: { text: "No microphone was found.", settings: false, failed: true } });
  expect(screen.queryByRole("alert")).toBeNull();
  await orbs[0]!.settle();
  expect(screen.getByRole("alert").textContent).toContain("No microphone was found.");
});

test("an app with a toolbar has the button there, and the page only the talk", async () => {
  vi.stubGlobal("bb", { native: { toolbar: { set: () => () => {}, setLevel: () => {} } } });
  const { change, rendered } = show();
  expect(rendered.container.textContent).toBe("");
  expect(sign()).toBeUndefined();
  await change(LIVE);
  expect(screen.getByRole("region", { name: "Voice conversation" })).toBeTruthy();
  await change({ phase: "idle" });
  await orbs[0]!.settle();
  expect(document.querySelector("canvas, img, button")).toBeNull();
});
