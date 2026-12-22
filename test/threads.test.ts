import { expect, test } from "vitest";
import { scoreTitle } from "../src/server/threads.ts";

test("scores spoken names against titles", () => {
  expect(scoreTitle("the Project Manager thread", "Project Manager")).toBe(1);
  expect(scoreTitle("pi audio coordinator", "pi-audio Coordinator")).toBe(1);
  expect(scoreTitle("PiAudio coordinator", "pi-audio Coordinator")).toBe(1);
  expect(scoreTitle("slick bios coordinator", "slicc-bios Coordinator")).toBeGreaterThan(0.7);
  expect(scoreTitle("project manager", "Kernel Coordinator")).toBeLessThan(0.35);
  expect(scoreTitle("manager", "Project Manager")).toBeGreaterThan(0.8);
  expect(scoreTitle("", "Project Manager")).toBe(0);
});
