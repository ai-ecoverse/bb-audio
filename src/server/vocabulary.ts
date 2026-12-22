import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { mostRelevant, relevanceOf } from "./relevance.ts";
import { listThreads, type Thread, titleOf } from "./threads.ts";

/** The most that a provider takes, and the longest term. */
const MAX_TERMS = 100;
const MAX_CHARS = 50;
/** A title this short is a name that the user says as a whole. */
const NAME_WORDS = 3;
/** Leaves room for the names in thread titles. */
const MAX_PROJECTS = 40;

/** Written in a way no ordinary word is: slicc-bios, WebRTC, gpt-5, CI. */
const isCoined = (word: string): boolean =>
  /\p{L}[-_.]\p{L}|\p{Ll}\p{Lu}|\p{Lu}{2}|\p{L}\d/u.test(word) && !/^thr_|^proj_|[/\\@:]/.test(word);

function namesIn(title: string): string[] {
  const words = title
    .split(/\s+/)
    // "#12 Fix it" and "Tests: Fix it" start a sentence at Fix, whose capital means nothing.
    .map((raw, index, all) => ({ raw, starts: index === 0 || /^#?\d|[:.!?–—-]$/.test(all[index - 1]!) }))
    .map(({ raw, starts }) => ({ word: raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""), starts }))
    .filter(({ word }) => word !== "");
  const spoken = words.map(({ word }) => word);
  if (spoken.length <= NAME_WORDS) return [spoken.join(" ")];
  // A capital inside a sentence marks a name.
  const isTitleCase = spoken.filter((word) => /^\p{Lu}/u.test(word)).length > spoken.length / 2;
  return words
    .filter(({ word, starts }) => isCoined(word) || (!isTitleCase && !starts && /^\p{Lu}\p{L}{2,}$/u.test(word)))
    .map(({ word }) => word);
}

/** Names the user is likely to say, the likeliest first. */
export function vocabularyOf(projects: Array<{ id: string; name: string }>, threads: Thread[]): string[] {
  const relevance = relevanceOf(threads);
  const busiest = [...projects].sort((a, b) => relevance.project(b.id) - relevance.project(a.id));
  const terms = new Map<string, string>();
  const add = (term: string) => {
    const key = term.toLowerCase();
    // "slicc-agent Coordinator" adds nothing to slicc-agent.
    const known = [key, ...key.split(" ")].some((word) => terms.has(word));
    if (term.length > 1 && term.length <= MAX_CHARS && !known) terms.set(key, term);
  };
  for (const { name } of busiest.slice(0, MAX_PROJECTS)) add(name);
  for (const thread of mostRelevant(threads, undefined)) {
    if (terms.size >= MAX_TERMS) break;
    for (const name of namesIn(titleOf(thread))) add(name);
  }
  return [...terms.values()].slice(0, MAX_TERMS);
}

export async function readVocabulary(sdk: BbPluginApi["sdk"]): Promise<string[]> {
  const [projects, threads] = await Promise.all([sdk.projects.list(), listThreads(sdk, false)]);
  return vocabularyOf(projects, threads);
}
