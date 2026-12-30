import type { ProviderId } from "../server/providers.ts";
import { z } from "zod";
import { deviceSchema } from "./devices.ts";

/** Tells open settings pages to read the spending again. */
export const SPENDING_CHANNEL = "spending";

export const viewSchema = z.object({
  threadId: z.string().nullable(),
  projectId: z.string().nullable(),
});
export type View = z.infer<typeof viewSchema>;

export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"),
    view: viewSchema,
    showsCards: z.boolean().default(false),
    /** What the user talks on. One that is not known here counts as not given, so that the call still starts. */
    device: deviceSchema.nullable().default(null).catch(null),
  }),
  z.object({ type: z.literal("view"), view: viewSchema }),
  z.object({
    type: z.literal("heard"),
    itemId: z.string(),
    heardMs: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal("gaps"),
    count: z.number().int().positive(),
    ms: z.number().nonnegative(),
    reserveMs: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal("ui_result"),
    id: z.string(),
    ok: z.boolean(),
    detail: z.string().max(500).optional(),
  }),
  z.object({ type: z.literal("text"), text: z.string().trim().min(1).max(4000) }),
  z.object({ type: z.literal("undo"), answerId: z.string().min(1) }),
  z.object({
    type: z.literal("answered"),
    entryId: z.string().min(1),
    label: z.string().max(200),
    isUndone: z.boolean(),
  }),
  z.object({ type: z.literal("stop") }),
]);
export type ClientMessage = z.input<typeof clientMessageSchema>;
export type Start = Extract<z.output<typeof clientMessageSchema>, { type: "start" }>;

/** What the voice speaks about: a thread, or one of the things that wait in it. */
export interface Subject {
  threadId: string;
  entryId: string | null;
}

/** A thread that a text points at; bb shows it as a link with the thread's title. */
export interface ThreadMention {
  kind: "thread";
  threadId: string;
  projectId: string;
  label: string;
}
export type Part = string | ThreadMention;

/** What the server asks the page that is talking to do. The plain text is for pages opened before `parts` existed. */
export type UiCommand =
  | { kind: "thread"; threadId: string }
  | { kind: "project"; projectId: string }
  | { kind: "compose"; prompt: string; parts?: Part[]; projectId?: string }
  | { kind: "insert"; text: string; parts?: Part[] };

export type EndReason = "user" | "idle" | "replaced" | "error" | "reload";

export type ServerMessage =
  | { type: "ready"; provider: string; providerId: ProviderId; model: string; voice: string }
  | { type: "reconnecting" }
  /** What the call has cost so far, an estimate until it ends, and what each further minute adds. weekBefore is what this week's earlier calls cost. */
  | { type: "spend"; cost: number; seconds: number; perMinute: number; weekBefore: number | null }
  /** A tool runs, so an answer takes a moment. */
  | { type: "working"; isWorking: boolean }
  /** Nobody has spoken for a while. */
  | { type: "quiet"; hangsUpInMs: number }
  | { type: "subject"; subject: Subject | null }
  /** Given by voice, and can be taken back for undoMs. */
  | { type: "answer"; id: string; entryId: string; label: string; to: string; undoMs: number }
  | { type: "answer_undone"; id: string }
  /** The binary messages that follow belong to this item. */
  | { type: "item"; itemId: string }
  | { type: "flush" }
  | {
      type: "transcript";
      role: "user" | "agent";
      itemId: string;
      text: string;
      final: boolean;
    }
  | { type: "action"; label: string; ok: boolean }
  | { type: "ui"; id: string; command: UiCommand }
  | {
      type: "ended";
      reason: EndReason;
      message?: string;
      /** The user has to change a setting before trying again. */
      needsSettings?: boolean;
      cost: number;
    };
