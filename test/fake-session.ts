import type { RealtimeEvent, RealtimeSession } from "@ai-ecoverse/pi-audio";
import type { Connect } from "../src/server/providers.ts";

type Context = Parameters<Connect>[1];

/** A provider session the test drives: push events in, read calls out. */
export class FakeSession {
  readonly calls: Array<[string, ...unknown[]]> = [];
  #queue: RealtimeEvent[] = [];
  #wake: (() => void) | undefined;
  #closed = false;
  constructor(
    readonly context: Context,
    readonly apiKey: string,
    readonly backendInstructions: string,
  ) {}
  push(...events: RealtimeEvent[]): void {
    this.#queue.push(...events);
    this.#wake?.();
  }
  drop(): void {
    this.#closed = true;
    this.#wake?.();
  }
  named(name: string): unknown[][] {
    return this.calls.filter(([call]) => call === name).map(([, ...args]) => args);
  }
  asSession(): RealtimeSession {
    const record = (name: string) => (...args: unknown[]) => void this.calls.push([name, ...args]);
    const self = this;
    return {
      model: {},
      appendAudio: record("appendAudio"),
      sendText: record("sendText"),
      inject: record("inject"),
      respond: record("respond"),
      interrupt: record("interrupt"),
      update: record("update"),
      async close() {
        self.calls.push(["close"]);
        self.drop();
        return { usage: { cost: { total: 0.01 } } };
      },
      async *[Symbol.asyncIterator]() {
        while (true) {
          const next = self.#queue.shift();
          if (next !== undefined) yield next;
          else if (self.#closed) return;
          else await new Promise<void>((resolve) => (self.#wake = resolve));
        }
      },
    } as unknown as RealtimeSession;
  }
}

export function fakeProvider() {
  const sessions: FakeSession[] = [];
  const connect: Connect = async (_provider, context, apiKey, backendInstructions) => {
    const session = new FakeSession(context, apiKey, backendInstructions);
    sessions.push(session);
    return session.asSession();
  };
  return { sessions, connect };
}
