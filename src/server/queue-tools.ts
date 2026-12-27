import { ACTIONS, belongsTo, describeEntry, describeQueue, type Entry, nameOf, type Queue, replyTo } from "./queue.ts";
import type { Outcome, ToolHost, VoiceTool } from "./tools.ts";

const failed = (text: string): Outcome => ({ text, ok: false });

const DECISION = {
  type: "string",
  description: 'The id in square brackets that a tool gave, or "current" for the one you last spoke about.',
};

function find(queue: Queue, entries: Entry[], spoken = "current"): Entry | undefined {
  const id = spoken.trim().replace(/^\[|\]$/g, "");
  return entries.find((entry) => entry.id === (/^(current|this)?$/i.test(id) ? queue.current : id));
}

/**
 * An agent can write its card anew while the user talks about it, and then its
 * entries have other ids. What the thread waits for now lets the voice go on at once.
 */
function missing(entries: Entry[], spoken = ""): Outcome {
  const threadId = /thr_\w+/.exec(spoken)?.[0];
  const same = threadId === undefined ? [] : entries.filter((entry) => belongsTo(entry, threadId));
  return failed(
    same.length > 0
      ? `Not done: that changed meanwhile. If one of these is the same thing, call again with its id. ${describeQueue(same)}`
      : `Not done: nothing waits under "${spoken}". Use an id in square brackets. ${describeQueue(entries)}`,
  );
}

export async function bringUp(host: ToolHost, queue: Queue, entry: Entry | undefined): Promise<void> {
  queue.focus(entry);
  host.about(entry === undefined ? null : { threadId: entry.threadId, entryId: entry.id });
  if (entry?.kind !== "secret" || host.showsCards) return;
  await host.ui({ kind: "thread", threadId: entry.threadId }).catch(() => undefined);
}

export async function listQueue(host: ToolHost, queue: Queue, threadId: string | null): Promise<Outcome> {
  const all = await queue.entries();
  queue.remember(all);
  const entries = threadId === null ? all : all.filter((entry) => belongsTo(entry, threadId));
  if (threadId !== null && entries.length === 0) {
    return {
      text: "Nothing in this thread waits for the user. Its latest reply can still say more: read_thread.",
      ok: true,
    };
  }
  await bringUp(host, queue, entries[0]);
  return { text: describeQueue(entries), ok: true };
}

const goOn = (next: Entry | undefined): string =>
  next === undefined ? "Nothing else waits for the user." : `Next: ${describeEntry(next)}`;

export const queueTools = (queue: Queue): Record<string, VoiceTool> => ({
  open_decision: {
    description:
      'Go to one of the things that wait for the user, and read all of it. Use it with "next" when the user says later, skip or next. The one you leave stays open.',
    properties: {
      decision: { type: "string", description: `${DECISION.description} "next" for the one after that.` },
    },
    required: ["decision"],
    async run(args, host) {
      const entries = await queue.entries();
      const isNext = args.decision?.trim().toLowerCase() === "next";
      const entry = isNext ? queue.after(queue.current, entries) : find(queue, entries, args.decision);
      queue.remember(entries);
      if (entry === undefined) {
        return isNext ? failed("Nothing else waits for the user.") : missing(entries, args.decision);
      }
      await bringUp(host, queue, entry);
      return { text: describeEntry(entry), ok: true };
    },
  },
  answer_decision: {
    description:
      "Answer one of the things that wait for the user, exactly as they decided. It goes out after 5 seconds, and take_back_answer undoes it until then. You get the next one.",
    properties: {
      decision: DECISION,
      action: {
        type: "string",
        enum: [...ACTIONS],
        description:
          "One of the actions listed with it. done: the user did it, which checks it off. answer: with choice or text. ask: send its agent a message. deny on a plan: send it back with the wish in text. handBack: leave it to the agent.",
      },
      choice: {
        type: "string",
        description: "For answer: the label of the option as it was listed. Several options go on a line each.",
      },
      text: { type: "string", description: "For answer, ask, or deny on a plan: the user's own words, written out." },
    },
    required: ["decision", "action"],
    async run(args, host) {
      const before = await queue.entries();
      queue.remember(before);
      const entry = find(queue, before, args.decision);
      if (entry === undefined) return missing(before, args.decision);
      if (entry.kind === "secret" && args.action !== "decline") await bringUp(host, queue, entry);
      const given = await queue.answer(
        entry,
        replyTo(entry, args.action ?? "", args.choice ?? "", args.text ?? ""),
      );
      if (given.undoMs > 0) host.answered(given);
      const label = `${given.label}, to ${given.to}`;
      const rest = await queue.entries().catch(() => before);
      const next = queue.after(entry.id, rest);
      await bringUp(host, queue, next);
      return { text: `Answered: ${label}. ${goOn(next)}`, label, ok: true };
    },
  },
  take_back_answer: {
    description: "Take back the last answer given with answer_decision. Works for about 5 seconds after it.",
    properties: {},
    required: [],
    async run(_args, host) {
      const { last } = queue;
      if (last === undefined) return failed("There is no answer to take back.");
      await takeBack(host, queue, last.id);
      return { text: "Taken back. It waits for an answer again.", label: `Took back ${last.label}`, ok: true };
    },
  },
});

export async function takeBack(host: ToolHost, queue: Queue, answerId: string): Promise<void> {
  const entryId = queue.last?.id === answerId ? queue.last.entryId : null;
  await queue.takeBack(answerId);
  host.takenBack(answerId);
  const entry = (await queue.entries()).find(({ id }) => id === entryId);
  if (entry !== undefined) await bringUp(host, queue, entry);
}

export async function noteScreenAnswer(
  host: ToolHost,
  queue: Queue,
  { entryId, label, isUndone }: { entryId: string; label: string; isUndone: boolean },
): Promise<string> {
  const entries = await queue.entries();
  const entry = entries.find(({ id }) => id === entryId);
  if (isUndone) {
    if (entry !== undefined) await bringUp(host, queue, entry);
    const who = entry === undefined ? "" : ` to ${nameOf(entry)}`;
    return `The user took back their answer${who} on the screen. It waits again. Say only "Taken back."`;
  }
  const next = queue.after(entryId, entries);
  await bringUp(host, queue, next);
  return `The user just answered on the screen themselves: ${label}. That one is settled. ${goOn(next)} Tell the user about the next one now, in one short sentence.`;
}
