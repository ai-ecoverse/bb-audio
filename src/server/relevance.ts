import type { Thread } from "./threads.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_MS = 7 * DAY_MS;
const HALF_LIFE_MS = DAY_MS;
/** What a thread keeps of its recency when its project has no other recent thread. */
const QUIET_PROJECT = 0.4;

/** Halves with every day since the thread was active. */
const recency = ({ updatedAt }: Thread, now: number): number =>
  0.5 ** (Math.max(0, now - updatedAt) / HALF_LIFE_MS);

export interface Relevance {
  /** Threads of a project that were active in the last week. */
  recentThreads(projectId: string): number;
  /** From 0 to 1, where 1 is the project with the most recent threads. */
  project(projectId: string): number;
  /** From 0 to 1: how recent a thread is, and how busy its project. */
  thread(thread: Thread): number;
}

/** What the user most likely means, judged by where the work of the last week was. */
export function relevanceOf(threads: Thread[], now = Date.now()): Relevance {
  const recent = new Map<string, number>();
  for (const { projectId, updatedAt } of threads) {
    if (now - updatedAt < RECENT_MS) recent.set(projectId, (recent.get(projectId) ?? 0) + 1);
  }
  const most = Math.max(1, ...recent.values());
  const recentThreads = (projectId: string) => recent.get(projectId) ?? 0;
  // Logarithmic, so that one very busy project does not bury the others.
  const project = (projectId: string) => Math.log1p(recentThreads(projectId)) / Math.log1p(most);
  return {
    recentThreads,
    project,
    thread: (thread) =>
      recency(thread, now) * (QUIET_PROJECT + (1 - QUIET_PROJECT) * project(thread.projectId)),
  };
}

/**
 * Within one project the latest first. Across projects, each gets places in
 * proportion to its recent threads, filled by its latest ones: with 8 recent
 * threads in one and 4 in another, two of the first for one of the second.
 */
export function mostRelevant(threads: Thread[], projectId: string | undefined, now = Date.now()): Thread[] {
  const latest = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
  if (projectId !== undefined) return latest.filter((thread) => thread.projectId === projectId);
  const { recentThreads } = relevanceOf(threads, now);
  const placed = new Map<string, number>();
  const claims = new Map<string, number>();
  for (const thread of latest) {
    const place = (placed.get(thread.projectId) ?? 0) + 1;
    placed.set(thread.projectId, place);
    claims.set(thread.id, (recency(thread, now) * Math.max(1, recentThreads(thread.projectId))) / place);
  }
  return latest.sort((a, b) => claims.get(b.id)! - claims.get(a.id)!);
}
