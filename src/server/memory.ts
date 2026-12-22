import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineEntry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

type Remembered = { role: "user" | "agent" | "action"; text: string; at: number };

const Turn = defineEntry<Remembered>("bb-audio.turn");
const context = BACKGROUND_CONTEXT;

export interface Memory {
  add(role: Remembered["role"], text: string): void;
  /** Recent turns, oldest first, as history for a new realtime session. */
  history(limit: number, maxAgeMs: number): Promise<Message[]>;
  forget(): Promise<void>;
  close(): Promise<void>;
}

function message({ role, text, at }: Remembered): Message {
  if (role === "user") return { role: "user", content: text, timestamp: at };
  const spoken = role === "action" ? `(I did this in bb: ${text})` : text;
  return {
    role: "assistant",
    content: [{ type: "text", text: spoken }],
    timestamp: at,
  } as Message;
}

/**
 * The conversation so far, in a pi-durable session, so that a dropped
 * connection, a provider's time limit, a server restart or a change of device
 * continues it. Writes are queued: the audio path never waits for the disk.
 */
export function openMemory(directory: string, onError: (error: unknown) => void): Memory {
  const folder = join(directory, "voice-memory");
  const open = async () => {
    await mkdir(folder, { recursive: true });
    const storage = await openNodeSqliteStorage(join(folder, "session.sqlite"));
    const harness = await Harness.open(
      storage,
      { models: createModels(), registry: createRegistry() },
      context,
    );
    return { harness, root: await harness.root(context) };
  };
  let session: ReturnType<typeof open> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };
  const ready = () => (session ??= open());
  const shut = async () => {
    const opened = session;
    session = undefined;
    if (opened !== undefined) await (await opened).harness.close(context);
  };

  return {
    add(role, text) {
      const data = { role, text, at: Date.now() };
      enqueue(async () => {
        const { root } = await ready();
        await root.commit((tx) => tx.appendEntry(Turn, root.id, { data }), context);
      }).catch(onError);
    },
    history(limit, maxAgeMs) {
      return enqueue(async () => {
        const { root } = await ready();
        const page = await root.entries({ order: "descending" }, limit, undefined, context);
        const since = Date.now() - maxAgeMs;
        return page.items
          .filter((entry) => Turn.is(entry))
          .map((entry) => entry.data)
          .filter((turn) => turn.at >= since)
          .reverse()
          .map(message);
      });
    },
    forget: () =>
      enqueue(async () => {
        await shut();
        await rm(folder, { recursive: true, force: true });
      }),
    close: () => enqueue(shut),
  };
}
