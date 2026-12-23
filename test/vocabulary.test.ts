import { expect, test } from "vitest";
import type { Thread } from "../src/server/threads.ts";
import { vocabularyOf } from "../src/server/vocabulary.ts";

const thread = (title: string, projectId = "quiet", daysAgo = 0): Thread => ({
  id: `${title}-${daysAgo}`,
  projectId,
  title,
  titleFallback: null,
  status: "idle",
  archivedAt: null,
  updatedAt: Date.now() - daysAgo * 24 * 60 * 60 * 1000,
});

test("lists busy projects first, then the names in thread titles", () => {
  const projects = [
    { id: "unused", name: "docs-site" },
    { id: "busy", name: "slicc-bios" },
  ];
  const terms = vocabularyOf(projects, [
    thread("Project Manager", "busy"),
    thread("slicc-bios Coordinator", "busy", 0.1),
    thread("#2784 Recover the wasm-git pins for Lars in WebRTC", "busy", 0.2),
    thread("Fix The Broken Build On Every Machine", "busy", 0.3),
  ]);
  expect(terms).toEqual(["slicc-bios", "docs-site", "Project Manager", "wasm-git", "Lars", "WebRTC"]);
});

test("stays within what a provider takes, and keeps room for threads", () => {
  const projects = Array.from({ length: 80 }, (_, index) => ({ id: `p${index}`, name: `project-${index}` }));
  const threads = Array.from({ length: 200 }, (_, index) => thread(`Thread${index}`));
  const terms = vocabularyOf([...projects, { id: "long", name: "x".repeat(51) }], threads);
  expect(terms).toHaveLength(100);
  expect(terms.filter((term) => term.startsWith("Thread"))).toHaveLength(60);
  expect(terms.every((term) => term.length <= 50)).toBe(true);
});
