import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { listThreads, type Thread, titleOf } from "./threads.ts";

type Sdk = BbPluginApi["sdk"];

/** One thread that waits for the user, and what it wants. */
interface Waiting {
  threadId: string;
  title: string;
  asks: string[];
}

const base = { threadId: z.string(), title: z.string() };

/** The parts of the Decisions plugin's answer that can be said aloud. */
const decisionsSchema = z.object({
  failed: z.array(z.object({ ...base, detail: z.string().nullable() })),
  questions: z.array(
    z.object({
      ...base,
      questions: z.array(
        z.object({ prompt: z.string(), options: z.array(z.object({ label: z.string() })) }),
      ),
    }),
  ),
  approvals: z.array(z.object({ ...base, detail: z.string().nullable() })),
  cards: z.array(
    z.object({
      ...base,
      summary: z.string(),
      items: z.array(
        z.object({
          kind: z.string(),
          text: z.string(),
          options: z.array(z.string()).optional(),
          recommended: z.string().optional(),
          state: z.string(),
        }),
      ),
    }),
  ),
});

type Item = z.output<typeof decisionsSchema>["cards"][number]["items"][number];

const KINDS: Record<string, string> = {
  question: "Question",
  next: "Proposed next step",
  loose: "For the user to do",
};

const choices = (options: string[] = [], recommended?: string): string =>
  (options.length > 0 ? ` Options: ${options.join("; ")}.` : "") +
  (recommended === undefined ? "" : ` Recommended: ${recommended}.`);

const cardItem = ({ kind, text, options, recommended }: Item): string =>
  `${KINDS[kind] ?? kind}: ${text}${choices(options, recommended)}`;

/** Everything waiting for the user, from the Decisions plugin or, without it, from bb itself. */
export async function listDecisions(sdk: Sdk): Promise<Waiting[]> {
  const waiting = new Map<string, Waiting>();
  const add = ({ threadId, title }: { threadId: string; title: string }, ...asks: string[]) => {
    const entry = waiting.get(threadId) ?? { threadId, title, asks: [] };
    entry.asks.push(...asks);
    waiting.set(threadId, entry);
  };
  const decisions = await sdk.plugins
    .callRpc({
      pluginId: "decisions",
      method: "listDecisions",
      input: { projectId: null },
      outputSchema: decisionsSchema,
    })
    .catch(() => undefined);
  if (decisions === undefined) {
    for (const thread of await listThreads(sdk, false)) {
      if (asksUser(thread)) add({ threadId: thread.id, title: titleOf(thread) }, "It waits for an answer.");
    }
    return [...waiting.values()];
  }
  for (const thread of decisions.questions) {
    add(
      thread,
      ...thread.questions.map(({ prompt, options }) => `Question: ${prompt}${choices(options.map(({ label }) => label))}`),
    );
  }
  for (const thread of decisions.approvals) add(thread, `Approval needed: ${thread.detail ?? "no details"}`);
  for (const card of decisions.cards) {
    const open = card.items.filter(({ state }) => state === "open");
    if (open.length > 0) add(card, card.summary, ...open.map(cardItem));
  }
  for (const thread of decisions.failed) add(thread, `Failed: ${thread.detail ?? "no details"}`);
  return [...waiting.values()];
}

const asksUser = (thread: Thread): boolean => thread.hasPendingInteraction === true;

const LISTED = 8;
const MAX_ASKS = 700;

/** What the model reads: one thread in full, or the first few of all. */
export function decisionsFor(waiting: Waiting[], threadId: string | null): string {
  if (threadId !== null) {
    const thread = waiting.find((entry) => entry.threadId === threadId);
    return thread === undefined
      ? "Nothing in this thread waits for the user. Its latest reply can still say more: read_thread."
      : `"${thread.title}":\n${thread.asks.join("\n")}`;
  }
  if (waiting.length === 0) return "Nothing waits for the user.";
  const shown = waiting.slice(0, LISTED).map(({ title, threadId: id, asks }) => {
    const text = asks.join("\n");
    return `"${title}" (${id}): ${text.length > MAX_ASKS ? `${text.slice(0, MAX_ASKS)}…` : text}`;
  });
  const count = waiting.length === 1 ? "1 thread waits" : `${waiting.length} threads wait`;
  return `${count} for the user${waiting.length > LISTED ? `, the first ${LISTED} are` : ""}:\n${shown.join("\n\n")}`;
}
