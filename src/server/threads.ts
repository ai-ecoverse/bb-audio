import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Sdk = BbPluginApi["sdk"];
type ListedThread = Awaited<ReturnType<Sdk["threads"]["list"]>>[number];
/** What a single thread read and a list row have in common, plus what only rows carry. */
export type Thread = Pick<
  ListedThread,
  "id" | "projectId" | "title" | "titleFallback" | "status" | "archivedAt" | "updatedAt"
> &
  Partial<Pick<ListedThread, "hasPendingInteraction" | "runtime">>;

export type Lookup =
  | { found: Thread; exact: boolean }
  | { candidates: Thread[] };

export const titleOf = (thread: { title: string | null; titleFallback?: string | null }): string =>
  thread.title ?? thread.titleFallback ?? "Untitled thread";

const normalize = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Words that name the thing asked for rather than its title: "the X thread". */
const FILLER = new Set(["the", "a", "thread", "threads", "chat", "called", "named", "one"]);
const wordsOf = (value: string): string[] => {
  const all = normalize(value).split(" ").filter(Boolean);
  const kept = all.filter((word) => !FILLER.has(word));
  return kept.length > 0 ? kept : all;
};

function bigrams(value: string): Map<string, number> {
  const counts = new Map<string, number>();
  const text = value.replaceAll(" ", "");
  for (let at = 0; at < text.length - 1; at += 1) {
    const pair = text.slice(at, at + 2);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

/** Dice coefficient over letter pairs: forgives how speech recognition spells names. */
function similarity(left: string, right: string): number {
  const a = bigrams(left);
  const b = bigrams(right);
  let shared = 0;
  let total = 0;
  for (const [pair, count] of a) {
    shared += Math.min(count, b.get(pair) ?? 0);
    total += count;
  }
  for (const count of b.values()) total += count;
  return total === 0 ? 0 : (2 * shared) / total;
}

/** How well a spoken name fits a title, from 0 to 1; 1 is the same words. */
export function scoreTitle(spoken: string, title: string): number {
  const asked = wordsOf(spoken);
  const has = wordsOf(title);
  const query = asked.join(" ");
  const name = has.join(" ");
  if (query === "" || name === "") return 0;
  if (query === name || query.replaceAll(" ", "") === name.replaceAll(" ", "")) return 1;
  const known = new Set(has);
  const covered = asked.filter((word) => known.has(word)).length / asked.length;
  const whole = covered === 1 ? 0.8 + 0.15 * (asked.length / has.length) : covered * 0.6;
  return Math.max(whole, similarity(query, name) * 0.9);
}

/** Short enough to be read by the voice, keeping the end, where replies put their question. */
export const excerpt = (text: string, limit: number): string => {
  if (text.length <= limit) return text;
  const tail = Math.floor(limit / 3);
  return `${text.slice(0, limit - tail)}\n[…]\n${text.slice(-tail)}`;
};

const LIKELY = 0.6;
const CLEAR_LEAD = 0.1;
const PAGE = 200;
const MAX_PAGES = 5;

export async function listThreads(sdk: Sdk, archived: boolean): Promise<Thread[]> {
  const threads: Thread[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const next = await sdk.threads.list({ archived, limit: PAGE, offset: page * PAGE });
    threads.push(...next);
    if (next.length < PAGE) break;
  }
  return threads;
}

/** Titles that fit what was said, best first. */
export async function rankThreads(
  sdk: Sdk,
  spoken: string,
  archived = false,
): Promise<Array<{ thread: Thread; score: number }>> {
  const ranked = (await listThreads(sdk, archived)).map((thread) => ({
    thread,
    score: scoreTitle(spoken, titleOf(thread)),
  }));
  return ranked
    .filter(({ score }) => score >= 0.35)
    .sort((a, b) => b.score - a.score || b.thread.updatedAt - a.thread.updatedAt);
}

/**
 * The thread a spoken name means: an id, "current", or a title. Two titles
 * that fit about equally well come back as candidates, for the user to choose.
 */
export async function findThread(
  sdk: Sdk,
  spoken: string,
  currentThreadId: string | null,
  archived = false,
): Promise<Lookup> {
  const name = spoken.trim();
  if (/^(current|this|this (one|thread)|the current (one|thread))$/i.test(name)) {
    if (currentThreadId === null) return { candidates: [] };
    return { found: await sdk.threads.get({ threadId: currentThreadId }), exact: true };
  }
  if (/^thr_[a-z0-9]+$/.test(name)) {
    return { found: await sdk.threads.get({ threadId: name }), exact: true };
  }
  const ranked = await rankThreads(sdk, name, archived);
  const [best, second] = ranked;
  if (best === undefined) return { candidates: [] };
  const lead = best.score - (second?.score ?? 0);
  if (best.score >= LIKELY && lead >= CLEAR_LEAD) {
    return { found: best.thread, exact: best.score >= 0.8 };
  }
  return { candidates: ranked.slice(0, 5).map(({ thread }) => thread) };
}
