import { placeOf } from "./devices.ts";
import { linkThreads, messageInput } from "./mentions.ts";
import {
  ACTIONS,
  belongsTo,
  describeEntry,
  describeQueue,
  type Entry,
  type Held,
  nameOf,
  type Queue,
  replyTo,
  same,
} from "./queue.ts";
import { clip, excerpt, findThread } from "./threads.ts";
import type { Outcome, ToolHost, VoiceTool } from "./tools.ts";

const failed = (text: string): Outcome => ({ text, ok: false });

const DECISION = {
  type: "string",
  description: 'The id in square brackets that a tool gave, or "current" for the one you last spoke about.',
};

const idIn = (spoken: string): string => spoken.trim().replace(/^\[|\]$/g, "");

function find(queue: Queue, entries: Entry[], spoken = "current"): Entry | undefined {
  const id = idIn(spoken);
  return entries.find((entry) => entry.id === (/^(current|this)?$/i.test(id) ? queue.current : id));
}

/**
 * An agent can write its card anew while the user talks about it, and then its
 * entries have other ids. What the thread waits for now lets the voice go on at once.
 */
function missing(queue: Queue, all: Entry[], spoken = ""): Outcome {
  const entries = queue.inScope(all);
  const threadId = /thr_\w+/.exec(spoken)?.[0];
  const same = threadId === undefined ? [] : entries.filter((entry) => belongsTo(entry, threadId));
  return failed(
    same.length > 0
      ? `Not done: that changed meanwhile. If one of these is the same thing, call again with its id. ${describeQueue(same, queue.scope)}`
      : `Not done: nothing waits under "${spoken}". Use an id in square brackets. ${describeQueue(entries, queue.scope)}`,
  );
}

export async function bringUp(host: ToolHost, queue: Queue, entry: Entry | undefined): Promise<void> {
  queue.focus(entry);
  host.about(entry === undefined ? null : { threadId: entry.threadId, entryId: entry.id });
  if (entry?.kind !== "secret" || host.showsCards) return;
  await host.ui({ kind: "thread", threadId: entry.threadId }).catch(() => undefined);
}

export async function listQueue(
  host: ToolHost,
  queue: Queue,
  threadId: string | null,
  elsewhere: boolean,
): Promise<Outcome> {
  const all = await queue.entries();
  queue.remember(all);
  queue.turnTo(elsewhere);
  const { scope } = queue;
  const entries = queue.inScope(all).filter((entry) => threadId === null || belongsTo(entry, threadId));
  if (threadId !== null && entries.length === 0) {
    queue.turnTo(false);
    return {
      text: `Nothing in this thread waits for the user${placeOf(scope)}. Its latest reply can still say more: read_thread.`,
      ok: true,
    };
  }
  await bringUp(host, queue, entries[0]);
  return { text: describeQueue(entries, scope), ok: true };
}

/** Makes the message to a thread one about a thing that waits, or did. */
export const ABOUT = {
  type: "string",
  description:
    'The id in square brackets of the thing that waits for the user which the message is about, also when it was answered or checked off earlier in this conversation. Never "current". The message then goes to the thread of that thing, so leave thread out, and has the thing quoted above it, so write only what the user said. The screen stays where it is.',
};

interface Message {
  threadId: string;
  title: string;
  /** For the user, should it not go out. */
  plain: string;
  /** The answer it is about, while that can be taken back. */
  held?: Held | undefined;
  send(): Promise<void>;
}

/** Sends a message now or, where one before it still waits, later. Says which, to begin a sentence. */
export async function deliver(host: ToolHost, { threadId, title, plain, held, send }: Message): Promise<string> {
  const { queue } = host;
  if (queue === null || (held === undefined && !queue.hasPending(threadId))) {
    await send();
    return "Sent";
  }
  queue.sendLater(threadId, held, send).catch((error: unknown) => {
    host.news(`The message to "${title}" did not go out: ${String(error)}. It was: ${plain}`);
  });
  return held === undefined
    ? "Goes out right after the message before it"
    : "Goes out right after the answer, unless that is taken back";
}

/** Sends the user's words about one of these things to its thread, below that thing as a quote. */
export async function tellAbout(args: Record<string, string>, host: ToolHost, queue: Queue): Promise<Outcome> {
  const id = idIn(args.about ?? "");
  const { entry, held, waiting } = await queue.find(id);
  if (entry === undefined) {
    const settled = queue.settled(waiting).slice(0, 5);
    return failed(
      [
        `Not sent: nothing in this conversation has the id "${id}". Use one in square brackets, or leave about out.`,
        settled.length === 0 ? "" : "Settled, the last one first:",
        ...settled.map((one) => `[${one.id}] ${nameOf(one)}: ${excerpt(one.text, 200)}`),
        describeQueue(queue.inScope(waiting), queue.scope),
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  const spoken = args.thread?.trim() ?? "";
  if (spoken !== "") {
    const lookup = await findThread(host.sdk, spoken, host.view().threadId);
    const named = "found" in lookup ? [lookup.found] : lookup.candidates;
    if (!named.some((thread) => belongsTo(entry, thread.id))) {
      return failed(
        `Not sent: [${id}] is from "${entry.title}", not from "${spoken}". Leave thread out to send it there, or leave about out to write to "${spoken}".`,
      );
    }
  }
  const { parts, plain, note } = await linkThreads(host.sdk, args.message?.trim() ?? "", host.view().threadId);
  if (plain === "") return failed("The message is empty. Ask the user what to send.");
  const { threadId, title, quote } = entry;
  const send = async () => {
    const input = [messageInput(quote === "" ? parts : [`${quote}\n\n`, ...parts])];
    await host.sdk.threads.send({ threadId, mode: "auto", input });
    host.watch(threadId);
  };
  const when = await deliver(host, { threadId, title, plain, held, send });
  return {
    text: `${when}, to "${title}" (${threadId}): ${plain}${note}`,
    label: `Told ${title}: ${clip(plain, 140)}`,
    ok: true,
  };
}

const nothingElse = ({ scope }: Queue): string => `Nothing else waits for the user${placeOf(scope)}.`;

/** Goes to what comes after an entry that is settled, and says what that is. */
async function goOn(host: ToolHost, queue: Queue, entryId: string, entries: Entry[]): Promise<string> {
  queue.settle(entryId);
  const next = queue.after(entryId, entries);
  const text = next === undefined ? nothingElse(queue) : `Next: ${describeEntry(next, queue.scope)}`;
  await bringUp(host, queue, next);
  return text;
}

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
        return isNext ? failed(nothingElse(queue)) : missing(queue, entries, args.decision);
      }
      await bringUp(host, queue, entry);
      return { text: describeEntry(entry, queue.scope), ok: true };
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
      text: {
        type: "string",
        description:
          "For answer, ask, or deny on a plan: the user's own words, written out. For done or handBack on something left for the user to do: what else they said about it, in their words. Its agent gets that with the thing quoted above it, so do not repeat the thing. Leave it out when they said no more than that it is done.",
      },
    },
    required: ["decision", "action"],
    async run(args, host) {
      const before = await queue.entries();
      queue.remember(before);
      const entry = find(queue, before, args.decision);
      if (entry === undefined) return missing(queue, before, args.decision);
      if (entry.kind === "secret" && args.action !== "decline") await bringUp(host, queue, entry);
      const { choice = "", text = "" } = args;
      const reply = replyTo(entry, args.action ?? "", choice, text);
      const given = await queue.answer(entry, reply);
      if (given.undoMs > 0) host.answered(given);
      const label = `${given.label}, to ${given.to}`;
      const rest = await queue.entries().catch(() => before);
      const isLeftOut = reply.text === undefined && text.trim() !== "" && !same(text, choice);
      const leftOut = isLeftOut
        ? ` The text did not go along. If it says more than the answer does, send it: tell_thread with about "${entry.id}".`
        : "";
      const next = await goOn(host, queue, entry.id, rest);
      return { text: `Answered [${entry.id}]: ${label}.${leftOut} ${next}`, label, ok: true };
    },
  },
  take_back_answer: {
    description:
      "Take back the last answer given with answer_decision, and what the user said about it. Works for about 5 seconds after it.",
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
  return `The user just answered on the screen themselves: ${label}. That one, [${entryId}], is settled. ${await goOn(host, queue, entryId, entries)} Tell the user about the next one now, in one short sentence.`;
}
