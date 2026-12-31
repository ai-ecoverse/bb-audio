import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Device } from "../shared/devices.ts";
import { isIn, nameOfDevice, placeOf, type Scope } from "./devices.ts";
import { excerpt } from "./threads.ts";

type Sdk = BbPluginApi["sdk"];

const PLUGIN = "decisions";
const HOLD_SECONDS = 5;
const OPEN_MS = 3000;
/** How long the plugin gets to send an answer whose time is over, before it is asked about it again. */
const SENDING_MS = 400;
const SENDING_CHECKS = 20;

const entrySchema = z.object({
  id: z.string(),
  kind: z.enum(["stuck", "failed", "question", "secret", "approval", "plan", "ready", "loose"]),
  threadId: z.string(),
  title: z.string(),
  coordinator: z.object({ threadId: z.string(), title: z.string() }).nullable(),
  text: z.string(),
  /**
   * The text as a quote, to go above the user's words in a message about it. Older versions of
   * the plugin leave it out, and those also drop words that go with done and handBack.
   */
  quote: z.string().default(""),
  short: z.string().nullable(),
  detail: z.string().nullable(),
  options: z.array(z.object({ value: z.string(), label: z.string(), description: z.string().nullable() })),
  recommended: z.string().nullable(),
  multiSelect: z.boolean(),
  allowsText: z.boolean(),
  waiting: z.number(),
  questions: z.array(z.unknown()).nullable(),
  /** Where it can be done; empty means anywhere. Older versions of the plugin leave it out. */
  devices: z.array(z.string()).default([]),
});
export type Entry = z.output<typeof entrySchema>;
type Kind = Entry["kind"];

/** An answer that can still be taken back, whoever gave it. */
const heldSchema = z.object({ answerId: z.string(), entryId: z.string(), sendsAt: z.number() });
export type Held = z.output<typeof heldSchema>;

const listSchema = z.object({ entries: z.array(z.unknown()), held: z.array(heldSchema).default([]) });
const receiptSchema = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
  answerId: z.string().optional(),
  sendsAt: z.number().optional(),
});

export const ACTIONS = [
  "answer",
  "run",
  "done",
  "handBack",
  "retry",
  "continue",
  "ask",
  "allow",
  "allowAlways",
  "deny",
  "decline",
] as const;
export type Action = (typeof ACTIONS)[number];

export interface Reply {
  action: Action;
  values?: string[];
  text?: string;
}

export interface GivenAnswer {
  id: string;
  entryId: string;
  label: string;
  to: string;
  undoMs: number;
}

const isKnown = (entry: Entry | undefined): entry is Entry => entry !== undefined;

export class Queue {
  readonly #sdk: Sdk;
  readonly #device: Device | null;
  /** Whether the user is going through what is for other devices, as they asked to. */
  #elsewhere = false;
  #known: Entry[] = [];
  /** All that waited at some time in this talk, so also what is settled by now. */
  readonly #seen = new Map<string, Entry>();
  /** The last message to each thread that has some waiting for an answer to be out. */
  readonly #pending = new Map<string, Promise<void>>();
  #current: string | null = null;
  #last: GivenAnswer | undefined;

  constructor(sdk: Sdk, device: Device | null) {
    this.#sdk = sdk;
    this.#device = device;
  }

  static async open(sdk: Sdk, device: Device | null): Promise<Queue | null> {
    const queue = new Queue(sdk, device);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), OPEN_MS);
    });
    const opened = queue.entries().then(
      () => queue,
      () => null,
    );
    return Promise.race([opened, late]).finally(() => clearTimeout(timer));
  }

  get current(): string | null {
    return this.#current;
  }

  get last(): GivenAnswer | undefined {
    return this.#last;
  }

  get scope(): Scope {
    return { device: this.#device, elsewhere: this.#elsewhere };
  }

  turnTo(elsewhere: boolean): void {
    this.#elsewhere = elsewhere && this.#device !== null;
  }

  /** What to count, name and go through now. */
  inScope(entries: Entry[]): Entry[] {
    return entries.filter(isIn(this.scope));
  }

  focus(entry: Entry | undefined): void {
    this.#current = entry?.id ?? null;
    if (entry === undefined || !isIn(this.scope)(entry)) this.#elsewhere = false;
  }

  async #read(): Promise<{ entries: Entry[]; held: Held[] }> {
    const { entries, held } = await this.#sdk.plugins.callRpc({
      pluginId: PLUGIN,
      method: "listQueue",
      input: {},
      outputSchema: listSchema,
    });
    const known = entries.map((entry) => entrySchema.safeParse(entry).data).filter(isKnown);
    for (const entry of known) this.#seen.set(entry.id, entry);
    return { entries: known, held };
  }

  /** All that waits, on any device. */
  async entries(): Promise<Entry[]> {
    return (await this.#read()).entries;
  }

  /** One that waits, or did earlier in this talk, with its answer if that can still be taken back. */
  async find(id: string): Promise<{ entry: Entry | undefined; held: Held | undefined; waiting: Entry[] }> {
    const { entries, held } = await this.#read();
    return { entry: this.#seen.get(id), held: held.find(({ entryId }) => entryId === id), waiting: entries };
  }

  /** What no longer waits, the last one settled in this talk first. */
  settled(waiting: Entry[]): Entry[] {
    const open = new Set(waiting.map(({ id }) => id));
    return [...this.#seen.values()].filter(({ id }) => !open.has(id)).reverse();
  }

  hasPending(threadId: string): boolean {
    return this.#pending.has(threadId);
  }

  /**
   * Sends a message after those that already wait for this thread, so that they keep their order.
   * One about an answer goes once that is out, and not at all if it is taken back.
   */
  sendLater(threadId: string, held: Held | undefined, send: () => Promise<void>): Promise<void> {
    const before = this.#pending.get(threadId) ?? Promise.resolve();
    const sent = before.then(async () => {
      if (held === undefined || (await this.#wentOut(held))) await send();
    });
    const over: Promise<void> = sent
      .catch(() => undefined)
      .then(() => {
        if (this.#pending.get(threadId) === over) this.#pending.delete(threadId);
      });
    this.#pending.set(threadId, over);
    return sent;
  }

  /** The plugin knows best: an answer can be taken back by voice, on any screen or on the command line. */
  async #wentOut({ answerId, entryId, sendsAt }: Held): Promise<boolean> {
    let wait = Math.max(0, sendsAt - Date.now());
    for (let check = 0; check < SENDING_CHECKS; check += 1) {
      await new Promise((resolve) => setTimeout(resolve, wait + SENDING_MS));
      wait = 0;
      const { entries, held } = await this.#read();
      if (held.some((answer) => answer.answerId === answerId)) continue;
      return ![...entries.map(({ id }) => id), ...held.map((answer) => answer.entryId)].includes(entryId);
    }
    return true;
  }

  remember(entries: Entry[]): void {
    this.#known = entries;
  }

  /** Answering something for this device, by voice or on the screen, ends going through the others. */
  settle(id: string): void {
    const entry = this.#known.find((known) => known.id === id);
    if (entry === undefined || !isIn(this.scope)(entry)) this.#elsewhere = false;
    const seen = this.#seen.get(id);
    if (seen === undefined) return;
    this.#seen.delete(id);
    this.#seen.set(id, seen);
  }

  after(id: string | null, all: Entry[]): Entry | undefined {
    const entries = this.inScope(all);
    const later = this.#known.slice(this.#known.findIndex((known) => known.id === id) + 1);
    const next = later.map((known) => entries.find((entry) => entry.id === known.id)).find(isKnown);
    return next ?? entries.find((entry) => entry.id !== id);
  }

  async answer(entry: Entry, reply: Reply): Promise<GivenAnswer> {
    const { ok, reason, answerId, sendsAt } = await this.#sdk.plugins.callRpc({
      pluginId: PLUGIN,
      method: "answerQueue",
      input: { entryId: entry.id, holdSeconds: HOLD_SECONDS, ...reply },
      outputSchema: receiptSchema,
    });
    if (!ok) throw new Error(reason ?? "bb did not take the answer.");
    const given = {
      id: answerId ?? "",
      entryId: entry.id,
      label: labelOf(entry, reply),
      to: nameOf(entry),
      undoMs: answerId === undefined ? 0 : Math.max(0, (sendsAt ?? 0) - Date.now()),
    };
    this.#last = given;
    return given;
  }

  async takeBack(answerId: string): Promise<void> {
    const { ok, reason } = await this.#sdk.plugins.callRpc({
      pluginId: PLUGIN,
      method: "undoAnswer",
      input: { answerId },
      outputSchema: receiptSchema,
    });
    if (!ok) throw new Error(reason ?? "The answer is already out.");
    if (this.#last?.id === answerId) this.#last = undefined;
  }
}

export const nameOf = ({ coordinator, title }: Entry): string => {
  const name = coordinator?.title ?? title;
  return name.replace(/\s+coordinator$/i, "") || name;
};

export const belongsTo = (entry: Entry, threadId: string): boolean =>
  entry.threadId === threadId || entry.coordinator?.threadId === threadId;

const hasSeveral = ({ questions }: Entry): boolean => (questions?.length ?? 0) > 1;

function actionsOf(entry: Entry): Action[] {
  const offered = entry.options.map(({ value }) => value);
  const accepted = ACTIONS.filter((action) => offered.includes(action));
  switch (entry.kind) {
    case "question":
      return hasSeveral(entry) ? [] : ["answer"];
    case "secret":
      return ["decline"];
    case "approval":
    case "plan":
      return accepted;
    case "ready":
      return ["run", "handBack", "ask"];
    case "loose":
      return ["done", "handBack"];
    case "stuck":
      return ["ask", "continue"];
    case "failed":
      return ["retry", "done", "ask"];
  }
}

const HEADLINES: Record<Kind, string> = {
  question: "asks",
  secret: "needs a key or password",
  approval: "asks before it does something",
  plan: "has a plan to approve",
  ready: "could start this step",
  loose: "leaves this for the user to do",
  stuck: "stands still",
  failed: "failed",
};

export const NO_SECRETS =
  "Keys and passwords are never taken by voice. Tell the user so: the card on their screen has a place to enter it. They can also go on without it (action decline).";
const ON_SCREEN = "It has several questions at once, which the user has to answer on the screen. Tell them so.";

export function describeEntry(entry: Entry, { device }: Scope, limit = 1500): string {
  const isHere = isIn({ device, elsewhere: false })(entry);
  const { kind, text, detail, options, recommended, waiting } = entry;
  const suggested = options.find(({ value }) => value === recommended);
  const choices = options.map(({ label, description }) =>
    description === null ? label : `${label} (${excerpt(description, 120)})`,
  );
  const actions = actionsOf(entry);
  return [
    `[${entry.id}] ${nameOf(entry)} ${HEADLINES[kind]}: ${excerpt(text, limit)}`,
    detail === null ? "" : `Details: ${excerpt(detail, limit)}`,
    isHere ? "" : `It can not be done on this device, only on: ${entry.devices.map(nameOfDevice).join(", ")}.`,
    kind === "question" && choices.length > 0
      ? `Options${entry.multiSelect ? ", several can be chosen" : ""}: ${choices.join("; ")}.`
      : "",
    suggested === undefined ? "" : `Suggested: ${suggested.label}.`,
    kind === "question" && entry.allowsText ? "The user can also answer in their own words." : "",
    waiting === 0 ? "" : waiting === 1 ? "1 worker waits for it." : `${waiting} workers wait for it.`,
    kind === "secret" ? NO_SECRETS : hasSeveral(entry) ? ON_SCREEN : "",
    actions.length === 0 ? "" : `Actions: ${actions.join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

const LISTED = 8;

export function describeQueue(entries: Entry[], scope: Scope): string {
  const place = placeOf(scope);
  if (entries.length === 0) return `Nothing waits for the user${place}.`;
  const shown = entries.slice(0, LISTED);
  const count = entries.length === 1 ? "1 thing waits" : `${entries.length} things wait`;
  const some = entries.length > LISTED ? `, the first ${LISTED} are` : "";
  return `${count} for the user${place}, the most urgent first${some}:\n${shown.map((entry) => describeEntry(entry, scope, 500)).join("\n\n")}`;
}

export const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function replyTo(entry: Entry, action: string, choice: string, text: string): Reply {
  if (entry.kind === "secret" && action !== "decline") throw new Error(NO_SECRETS);
  if (hasSeveral(entry)) throw new Error(ON_SCREEN);
  const allowed = actionsOf(entry);
  const known = allowed.find((name) => name === action);
  if (known === undefined) {
    throw new Error(
      allowed.length === 0
        ? "This can only be answered in the thread itself."
        : `That does not fit here. Possible actions: ${allowed.join(", ")}.`,
    );
  }
  const words = text.trim();
  if (known === "answer") return answerTo(entry, choice, words);
  if (known === "ask" && words === "") throw new Error("The message is empty. Ask the user what to say.");
  const takesText =
    known === "ask" || (known === "deny" && entry.kind === "plan") || (entry.kind === "loose" && entry.quote !== "");
  return takesText && words !== "" ? { action: known, text: words } : { action: known };
}

function answerTo(entry: Entry, choice: string, text: string): Reply {
  const whole = entry.options.find(({ value, label }) => same(value, choice) || same(label, choice));
  const spoken = whole === undefined ? choice.split("\n").filter((line) => line.trim() !== "") : [choice];
  const values = spoken.map((name) => {
    const option = entry.options.find(({ value, label }) => same(value, name) || same(label, name));
    if (option === undefined) {
      const labels = entry.options.map(({ label }) => label).join("; ");
      throw new Error(`There is no option "${name.trim()}". The options are: ${labels}.`);
    }
    return option.value;
  });
  if (values.length > 1 && !entry.multiSelect) throw new Error("Only one option can be chosen. Ask the user which.");
  if (values.length > 0) return { action: "answer", values };
  if (text === "") throw new Error("The answer is empty. Ask the user what to answer.");
  if (!entry.allowsText) throw new Error("Only one of the options is an answer here.");
  return { action: "answer", text };
}

const LABELS: Record<Exclude<Action, "answer">, string> = {
  run: "Run it",
  done: "Done",
  handBack: "Handed back",
  retry: "Try again",
  continue: "Go on",
  ask: "Asked",
  allow: "Allowed",
  allowAlways: "Always allowed",
  deny: "Not allowed",
  decline: "Go on without it",
};
const MAX_LABEL = 60;
const shorten = (text: string): string => (text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text);

function labelOf(entry: Entry, { action, values = [], text }: Reply): string {
  const chosen = entry.options.filter(({ value }) => values.includes(value)).map(({ label }) => label);
  if (chosen.length > 0) return shorten(chosen.join(", "));
  if (action === "deny" && entry.kind === "plan") return "Change the plan";
  if (action === "allow" && entry.kind === "plan") return "Start the plan";
  if (action === "run" && entry.short !== null) return entry.short;
  if (entry.kind === "loose" && action !== "answer" && text !== undefined) {
    return shorten(`${LABELS[action]}: ${text}`);
  }
  if (text !== undefined) return shorten(text);
  return action === "answer" ? "Answered" : LABELS[action];
}
