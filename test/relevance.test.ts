import { expect, test, vi } from "vitest";
import { mostRelevant, relevanceOf } from "../src/server/relevance.ts";
import { findProject, findThread, rankProjects, rankTitles, type Thread } from "../src/server/threads.ts";

const HOUR = 60 * 60 * 1000;
const now = Date.now();
const thread = (id: string, projectId: string, hoursAgo: number, title = id): Thread => ({
  id,
  projectId,
  title,
  titleFallback: null,
  status: "idle",
  archivedAt: null,
  updatedAt: now - hoursAgo * HOUR,
});
const ids = (threads: Thread[]) => threads.map(({ id }) => id);

const busy = [1, 5, 9, 13].map((hours) => thread(`busy_${hours}`, "busy", hours));
const quiet = [thread("quiet_2", "quiet", 2), thread("quiet_400", "quiet", 400)];
const threads = [...quiet, ...busy];

test("weighs projects by their threads of the last week", () => {
  const relevance = relevanceOf(threads, now);
  expect(relevance.recentThreads("quiet")).toBe(1);
  expect(relevance.project("busy")).toBe(1);
  expect(relevance.project("quiet")).toBeGreaterThan(0.3);
  expect(relevance.project("quiet")).toBeLessThan(0.6);
  expect(relevance.project("unused")).toBe(0);
});

test("orders by recency within a project, and by both across projects", () => {
  expect(ids(mostRelevant(threads, "quiet", now))).toEqual(["quiet_2", "quiet_400"]);
  expect(ids(mostRelevant(threads, undefined, now))).toEqual([
    "busy_1",
    "busy_5",
    "busy_9",
    "quiet_2",
    "busy_13",
    "quiet_400",
  ]);
  const stale = busy.map((entry) => ({ ...entry, updatedAt: entry.updatedAt - 72 * HOUR }));
  expect(ids(mostRelevant([...stale, ...quiet], undefined, now))[0]).toBe("quiet_2");
});

test("settles equal titles by relevance only where a guess does no harm", async () => {
  const named = [thread("old", "quiet", 90, "Release"), thread("new", "busy", 1, "Release"), ...busy];
  const sdk = { threads: { list: vi.fn(async () => named) } } as never;
  expect(rankTitles("release", named).map((entry) => entry.thread.id)).toEqual(["new", "old"]);
  expect(await findThread(sdk, "release", null, { guess: true })).toMatchObject({ found: { id: "new" } });
  expect(await findThread(sdk, "release", null)).toMatchObject({ candidates: [{ id: "new" }, { id: "old" }] });
  const better = [thread("exact", "quiet", 90, "Release notes"), thread("near", "busy", 1, "Release"), ...busy];
  expect(rankTitles("release notes", better)[0]?.thread.id).toBe("exact");
});

test("puts the busiest project first, and prefers it among equal names", async () => {
  const projects = ["idle", "quiet", "busy"].map((id) => ({ id, name: id === "idle" ? "Docs" : `Site ${id}` }));
  const sdk = { threads: { list: async () => threads }, projects: { list: async () => projects } } as never;
  expect((await rankProjects(sdk)).map(({ id }) => id)).toEqual(["busy", "quiet", "idle"]);
  expect((await findProject(sdk, "site"))?.id).toBe("busy");
  expect((await findProject(sdk, "docs"))?.id).toBe("idle");
  expect(await findProject(sdk, "zebra")).toBeUndefined();
});
