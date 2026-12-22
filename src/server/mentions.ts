import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Part } from "../shared/protocol.ts";
import { findThread, titleOf } from "./threads.ts";

type Sdk = BbPluginApi["sdk"];
type Input = Parameters<Sdk["threads"]["send"]>[0]["input"][number];

/** How the model marks a thread's name inside a text. */
const MARKED = /\[\[([^[\]]+)\]\]/g;

export const MARK_THREADS =
  " Where it refers to another thread by name, put that name in double square brackets, such as [[Release notes]], to link the thread.";

export interface Written {
  parts: Part[];
  /** The text with names only, for people and for the model. */
  plain: string;
  /** Tells the model about names that did not become links, or is empty. */
  note: string;
}

/** Turns marked names into mentions, where exactly one thread clearly fits. */
export async function linkThreads(sdk: Sdk, text: string, currentThreadId: string | null): Promise<Written> {
  const parts: Part[] = [];
  const unclear: string[] = [];
  let end = 0;
  for (const match of text.matchAll(MARKED)) {
    const name = match[1]!.trim();
    const lookup = await findThread(sdk, name, currentThreadId).catch(() => ({ candidates: [] }));
    parts.push(text.slice(end, match.index));
    end = match.index + match[0].length;
    if ("found" in lookup && lookup.exact) {
      const { id, projectId } = lookup.found;
      parts.push({ kind: "thread", threadId: id, projectId, label: titleOf(lookup.found) });
    } else {
      parts.push(name);
      unclear.push(name);
    }
  }
  parts.push(text.slice(end));
  return {
    parts: parts.filter((part) => part !== ""),
    plain: parts.map((part) => (typeof part === "string" ? part : part.label)).join(""),
    note: unclear.length === 0 ? "" : ` Not linked, because no single thread fits: ${unclear.join("; ")}.`,
  };
}

/** The form in which bb stores a message with mentions. */
export function messageInput(parts: Part[]): Input {
  let text = "";
  const mentions: Extract<Input, { type: "text" }>["mentions"] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    const start = text.length;
    text += `@thread:${part.threadId}`;
    mentions.push({ start, end: text.length, resource: part });
  }
  return { type: "text", text, mentions };
}
