import type { RealtimeEvent, RealtimeSession } from "@ai-ecoverse/pi-audio";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import {
  type ClientMessage,
  type EndReason,
  type ServerMessage,
  type UiCommand,
  type View,
} from "../shared/protocol.ts";
import type { Device } from "../shared/devices.ts";
import { SAMPLE_RATE } from "../shared/sample-rate.ts";
import type { RunCli } from "./commands.ts";
import type { Memory } from "./memory.ts";
import type { Connect, VoiceProvider } from "./providers.ts";
import type { Queue } from "./queue.ts";
import { noteScreenAnswer, takeBack } from "./queue-tools.ts";
import type { Spent } from "./spending.ts";
import { excerpt } from "./threads.ts";
import { runTool, toolDefinitions, type ToolHost } from "./tools.ts";
import { readVocabulary } from "./vocabulary.ts";

const HISTORY_TURNS = 40;
const HISTORY_AGE_MS = 12 * 60 * 60 * 1000;
const VOCABULARY_MS = 1000;
const UI_TIMEOUT_MS = 4000;
const GOODBYE_TIMEOUT_MS = 8000;
/** After this much silence the page says when the call ends. */
const QUIET_MS = 60_000;
/**
 * Tool calls run in the order they were asked for. A call that takes longer
 * than this, such as a long bb command, lets the next one start.
 */
const TOOL_TURN_MS = 15_000;
const STABLE_MS = 30_000;
const MAX_ATTEMPTS = 4;
/** A first connection can be dropped by the network, but a refused key stays refused. */
const MAX_FIRST_ATTEMPTS = 1;
/** How far ahead of real time a burst of microphone audio may run. */
const MAX_BURST_MS = 1000;

/** News waits until the user has been quiet this long, but not forever in a noisy room. */
const NEWS_QUIET_MS = 3000;
const NEWS_MAX_WAIT_MS = 20_000;

const FORMAT = { encoding: "pcm16", sampleRate: SAMPLE_RATE, channels: 1 } as const;

export interface Page {
  send(message: ServerMessage): void;
  audio(chunk: Uint8Array): void;
  close(): void;
}

export interface ConversationOptions {
  sdk: BbPluginApi["sdk"];
  log: BbPluginApi["log"];
  page: Page;
  provider: VoiceProvider;
  connect: Connect;
  apiKey: string;
  voice: string;
  instructions: string;
  backendInstructions: string;
  memory: Memory;
  runCli: RunCli;
  idleMs: number;
  retryMs?: number;
  view: View;
  queue: Queue | null;
  showsCards: boolean;
  device: Device | null;
  /** What this week's earlier calls cost, or null if that is not known. */
  weekBefore: number | null;
  onEnd(): void;
  onSpent(spent: Spent): void;
}

type ToolCallEvent = Extract<RealtimeEvent, { type: "tool_call" }>;

/** The longest pause that still belongs to a reply. */
const PAUSE_MS = 500;
const isSilent = (chunk: Uint8Array): boolean => chunk.every((byte) => byte === 0);

/** One call: a page's audio on one side, a provider's realtime sessions on the other. */
export class Conversation {
  readonly #options: ConversationOptions;
  readonly #watched = new Set<string>();
  readonly #pendingUi = new Map<string, (failure: string | null) => void>();
  readonly #host: ToolHost;
  #view: View;
  #session: RealtimeSession | undefined;
  readonly #openedAt = Date.now();
  #connectingAt = 0;
  #started = false;
  #ended = false;
  #ending: Promise<void> | undefined;
  #cost = 0;
  #seconds = 0;
  /** Of the open session, to estimate what it costs before the provider says so. */
  #meter: { startedAt: number; outputBytes: number } | undefined;
  #lastActive = Date.now();
  #idleTimer: ReturnType<typeof setInterval>;
  #goodbye: ReturnType<typeof setTimeout> | undefined;
  #micClock = 0;
  #itemId: string | undefined;
  #silentMs = 0;
  #heard: { itemId: string; text: string } | undefined;
  #kept: { itemId: string; text: string } | undefined;
  #userSpokeAt = 0;
  #news: string[] = [];
  #newsTimer: ReturnType<typeof setTimeout> | undefined;
  /** The tool calls asked for so far, one after another. */
  #tools: Promise<void> = Promise.resolve();
  #running = 0;
  /** Calls waiting for their turn; the provider can still take them back. */
  readonly #waiting = new Set<ToolCallEvent>();

  constructor(options: ConversationOptions) {
    this.#options = options;
    this.#view = options.view;
    this.#host = {
      sdk: options.sdk,
      view: () => this.#view,
      ui: (command) => this.#ui(command),
      runCli: options.runCli,
      news: (text) => this.#queueNews(text),
      watch: (threadId) => this.#watched.add(threadId),
      hangUp: () => {
        this.#goodbye ??= setTimeout(() => void this.end("user"), GOODBYE_TIMEOUT_MS);
      },
      queue: options.queue,
      showsCards: options.showsCards,
      device: options.device,
      about: (subject) => options.page.send({ type: "subject", subject }),
      answered: (answer) => options.page.send({ type: "answer", ...answer }),
      takenBack: (id) => options.page.send({ type: "answer_undone", id }),
    };
    this.#idleTimer = setInterval(
      () => {
        const quietMs = Date.now() - this.#lastActive;
        if (quietMs >= options.idleMs) void this.end("idle");
        else if (this.#started && quietMs >= Math.min(QUIET_MS, options.idleMs / 2)) {
          options.page.send({ type: "quiet", hangsUpInMs: options.idleMs - quietMs });
        }
      },
      Math.min(15_000, options.idleMs),
    );
  }

  async run(): Promise<void> {
    const { retryMs = 1000 } = this.#options;
    let everStarted = false;
    for (let attempt = 0; !this.#ended; attempt += 1) {
      const openedAt = Date.now();
      let failure: string | undefined;
      try {
        failure = await this.#serve();
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      if (this.#ended) return;
      everStarted ||= this.#started;
      this.#started = false;
      if (Date.now() - openedAt > STABLE_MS) attempt = 0;
      if (attempt >= (everStarted ? MAX_ATTEMPTS : MAX_FIRST_ATTEMPTS)) {
        void this.end("error", failure ?? "The voice service closed the connection.");
        return;
      }
      this.#options.log.info(`voice session closed, reconnecting: ${failure ?? "no reason given"}`);
      if (everStarted) this.#options.page.send({ type: "reconnecting" });
      await new Promise((resolve) => setTimeout(resolve, retryMs * 2 ** attempt));
    }
  }

  audio(chunk: Uint8Array): void {
    if (!this.#started || this.#ended) return;
    const now = Date.now();
    const clock = Math.max(this.#micClock, now) + chunk.byteLength / 2 / (SAMPLE_RATE / 1000);
    if (clock > now + MAX_BURST_MS) return;
    this.#micClock = clock;
    this.#attempt(() => this.#session?.appendAudio({ data: chunk, format: FORMAT, timestamp: 0 }));
  }

  receive(message: ClientMessage): void {
    switch (message.type) {
      case "start":
      case "view":
        this.#view = message.view;
        return;
      case "heard":
        if (this.#options.provider.model.truncation !== "client") return;
        this.#attempt(() =>
          this.#session?.interrupt({ itemId: message.itemId, heardMs: Math.round(message.heardMs) }),
        );
        return;
      case "gaps":
        this.#options.log.info(
          `the sound stopped ${message.count} times for ${Math.round(message.ms)} ms in all, now ${Math.round(message.reserveMs)} ms in reserve`,
        );
        return;
      case "ui_result":
        this.#pendingUi.get(message.id)?.(message.ok ? null : (message.detail ?? "The page refused."));
        return;
      case "text":
        this.#typed(message.text);
        return;
      case "undo":
        void this.#undo(message.answerId);
        return;
      case "answered":
        void this.#answeredOnScreen(message);
        return;
      case "stop":
        void this.end("user");
        return;
    }
  }

  #typed(text: string): void {
    if (!this.#started || this.#ended) return;
    this.#lastActive = Date.now();
    this.#rememberHeard();
    this.#options.page.send({ type: "transcript", role: "user", itemId: `typed-${randomUUID()}`, text, final: true });
    this.#options.memory.add("user", text);
    this.#attempt(() => this.#session?.sendText(text));
  }

  async #undo(answerId: string): Promise<void> {
    const { queue, page, log } = this.#options;
    if (queue === null) return;
    try {
      await takeBack(this.#host, queue, answerId);
      this.#note('The user took back that answer on the screen. It waits again. Say only "Taken back."');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log.warn(`an answer could not be taken back: ${reason}`);
      page.send({ type: "action", label: `Not taken back: ${reason}`, ok: false });
    }
  }

  async #answeredOnScreen(answer: { entryId: string; label: string; isUndone: boolean }): Promise<void> {
    const { queue, log } = this.#options;
    if (queue === null) return;
    try {
      this.#note(await noteScreenAnswer(this.#host, queue, answer));
    } catch (error) {
      log.warn(`the queue could not be read: ${String(error)}`);
    }
  }

  /** Say that a thread the user messaged by voice has finished. */
  announce(threadId: string, title: string, outcome: "finished" | "failed", reply: string | null): void {
    if (!this.#started || !this.#watched.delete(threadId)) return;
    const news = outcome === "finished" ? `${title} has finished.` : `${title} ran into an error.`;
    this.#queueNews(reply === null ? news : `${news} It wrote:\n${excerpt(reply, 3000)}`);
  }

  #queueNews(text: string): void {
    if (!this.#started || this.#ended) return;
    this.#news.push(text);
    this.#lastActive = Date.now();
    if (this.#newsTimer === undefined) this.#tellNews(Date.now() + NEWS_MAX_WAIT_MS);
  }

  /** Speak the news once the user has stopped talking. */
  #tellNews(deadline: number): void {
    const wait = Math.min(this.#userSpokeAt + NEWS_QUIET_MS, deadline) - Date.now();
    if (wait > 0) {
      this.#newsTimer = setTimeout(() => this.#tellNews(deadline), wait);
      return;
    }
    this.#newsTimer = undefined;
    const text = `News from bb, not from the user: ${this.#news.splice(0).join("\n\n")}\n\nTell the user now what this is about and what it says, in your own words, in one or two short sentences. Start with what they have to know or decide.`;
    this.#note(text);
  }

  /** Has the voice react to something the user did not say. */
  #note(text: string): void {
    if (!this.#started || this.#ended) return;
    this.#lastActive = Date.now();
    this.#attempt(() => {
      if (this.#options.provider.speaksVerbatim) this.#session?.sendText(text);
      else this.#session?.inject(text, "when_idle");
    });
  }

  /** Resolves when the provider's session is closed and paid for. */
  end(reason: EndReason, message?: string): Promise<void> {
    return (this.#ending ??= this.#end(reason, message));
  }

  async #end(reason: EndReason, message?: string): Promise<void> {
    this.#ended = true;
    clearInterval(this.#idleTimer);
    clearTimeout(this.#goodbye);
    clearTimeout(this.#newsTimer);
    this.#rememberHeard();
    for (const settle of this.#pendingUi.values()) settle("The conversation ended.");
    const session = this.#session;
    this.#options.log.info(
      `conversation ended (${reason}) after ${Math.round((Date.now() - this.#openedAt) / 1000)} s`,
    );
    this.#options.onEnd();
    await this.#close(session);
    this.#options.page.send({
      type: "ended",
      reason,
      cost: this.#cost,
      ...(message === undefined ? {} : { message }),
    });
    this.#options.page.close();
  }

  async #serve(): Promise<string | undefined> {
    const { provider, connect, memory, voice, instructions, backendInstructions, apiKey } = this.#options;
    const [history, vocabulary] = await Promise.all([
      memory.history(HISTORY_TURNS, HISTORY_AGE_MS).catch((error) => {
        this.#options.log.warn(`voice memory could not be read: ${String(error)}`);
        return [];
      }),
      provider.takesVocabulary ? this.#vocabulary() : undefined,
    ]);
    if (this.#ended) return undefined;
    const context = {
      instructions,
      voice,
      tools: toolDefinitions(this.#options.queue, this.#options.device),
      history,
      ...(vocabulary === undefined ? {} : { vocabulary }),
    };
    this.#connectingAt = Date.now();
    const session = await connect(provider, context, apiKey, backendInstructions);
    if (this.#ended) {
      await session.close();
      return undefined;
    }
    this.#session = session;
    let failure: string | undefined;
    for await (const event of session) {
      if (event.type === "error") {
        this.#options.log.warn(`${provider.name}: ${event.error}`);
        if (event.fatal || !this.#started) failure ??= event.error;
        continue;
      }
      this.#handle(session, event);
    }
    if (!this.#ended) await this.#close(session);
    return failure;
  }

  /** Only helps to spell names, so the conversation starts without it when it is missing or slow. */
  async #vocabulary(): Promise<string[] | undefined> {
    const late = new Promise<undefined>((resolve) => setTimeout(resolve, VOCABULARY_MS));
    const read = readVocabulary(this.#options.sdk).catch((error) => {
      this.#options.log.warn(`names for the voice could not be read: ${String(error)}`);
      return undefined;
    });
    return Promise.race([read, late]);
  }

  async #close(session: RealtimeSession | undefined): Promise<void> {
    if (session === undefined) return;
    if (this.#session === session) this.#session = undefined;
    const seconds = this.#sessionSeconds();
    this.#meter = undefined;
    try {
      const cost = (await session.close()).usage.cost.total;
      this.#cost += cost;
      this.#seconds += seconds;
      this.#options.onSpent({ seconds, cost });
    } catch (error) {
      this.#options.log.warn(`closing the voice session failed: ${String(error)}`);
    }
  }

  #sessionSeconds(): number {
    return this.#meter === undefined ? 0 : (Date.now() - this.#meter.startedAt) / 1000;
  }

  /** Providers charge for the time a session is open, and some also for the speech they send. */
  #sendSpend(): void {
    const { perInputMinute = 0, perOutputMinute = 0 } = this.#options.provider.model.audioCost ?? {};
    const seconds = this.#sessionSeconds();
    const outputSeconds = (this.#meter?.outputBytes ?? 0) / 2 / SAMPLE_RATE;
    this.#options.page.send({
      type: "spend",
      cost: this.#cost + (seconds * perInputMinute + outputSeconds * perOutputMinute) / 60,
      seconds: this.#seconds + seconds,
      perMinute: perInputMinute,
      weekBefore: this.#options.weekBefore,
    });
  }

  #handle(session: RealtimeSession, event: RealtimeEvent): void {
    const { page, provider, voice, memory } = this.#options;
    switch (event.type) {
      case "session_start":
        this.#started = true;
        this.#kept = undefined;
        this.#options.log.info(`${provider.name} connected in ${Date.now() - this.#connectingAt} ms`);
        this.#lastActive = Date.now();
        page.send({ type: "ready", provider: provider.name, providerId: provider.id, model: provider.model.id, voice });
        this.#meter = { startedAt: Date.now(), outputBytes: 0 };
        this.#sendSpend();
        return;
      case "input_speech_start":
        this.#lastActive = Date.now();
        this.#userSpokeAt = Date.now();
        page.send({ type: "flush" });
        return;
      case "input_transcript":
        this.#lastActive = Date.now();
        if (event.text !== this.#heard?.text) this.#userSpokeAt = Date.now();
        if (this.#heard !== undefined && this.#heard.itemId !== event.itemId) this.#rememberHeard();
        this.#heard = { itemId: event.itemId, text: event.text };
        page.send({ ...event, type: "transcript", role: "user" });
        return;
      case "output_audio":
        this.#play(event.itemId, event.chunk.data);
        return;
      case "output_transcript":
        page.send({
          type: "transcript",
          role: "agent",
          itemId: event.itemId,
          text: event.text,
          final: event.final,
        });
        if (event.final && event.text.trim() !== "") {
          this.#rememberHeard();
          memory.add("agent", event.text.trim());
        }
        return;
      case "tool_call":
        this.#lastActive = Date.now();
        this.#rememberHeard();
        this.#queueTool(session, event);
        return;
      case "tool_call_cancelled":
        for (const waiting of this.#waiting) {
          if (event.callId !== "" && waiting.call.id === event.callId) this.#waiting.delete(waiting);
        }
        return;
      case "response_done":
        this.#sendSpend();
        if (this.#goodbye !== undefined) void this.end("user");
        return;
    }
  }

  /**
   * GPT-Live streams silence as well, between replies and within them. A pause
   * goes along: without it the page would use up its reserve and stop in the
   * middle of the next word.
   */
  #play(itemId: string, chunk: Uint8Array): void {
    if (isSilent(chunk)) {
      this.#silentMs += chunk.byteLength / 2 / (SAMPLE_RATE / 1000);
      if (this.#itemId !== itemId || this.#silentMs > PAUSE_MS) {
        this.#itemId = undefined;
        return;
      }
    } else {
      this.#silentMs = 0;
      this.#lastActive = Date.now();
      if (this.#meter !== undefined) this.#meter.outputBytes += chunk.byteLength;
    }
    if (this.#itemId !== itemId) {
      this.#itemId = itemId;
      this.#options.page.send({ type: "item", itemId });
    }
    this.#options.page.audio(chunk);
  }

  /**
   * Runs a call after the ones asked for before it, so that two messages
   * reach a thread, and two dictations the message box, in the order spoken.
   */
  #queueTool(session: RealtimeSession, event: ToolCallEvent): void {
    this.#waiting.add(event);
    this.#tools = this.#tools.then(() => {
      if (!this.#waiting.delete(event)) {
        this.#options.log.info(`${event.call.name} skipped: the provider withdrew it`);
        return;
      }
      if (this.#ended) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const turnOver = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, TOOL_TURN_MS);
      });
      const run = this.#runTool(session, event).catch((error: unknown) => {
        this.#options.log.warn(`${event.call.name} failed: ${String(error)}`);
      });
      return Promise.race([run, turnOver]).finally(() => clearTimeout(timer));
    });
  }

  async #runTool(
    session: RealtimeSession,
    { call }: ToolCallEvent,
  ): Promise<void> {
    const startedAt = Date.now();
    this.#setWorking(1);
    const outcome = await runTool(call.name, call.arguments, this.#host).finally(() => this.#setWorking(-1));
    this.#options.log.info(`${call.name} ${outcome.ok ? "done" : "failed"} in ${Date.now() - startedAt} ms`);
    this.#lastActive = Date.now();
    if (outcome.label !== undefined) {
      this.#options.page.send({ type: "action", label: outcome.label, ok: outcome.ok });
      if (outcome.ok) this.#options.memory.add("action", outcome.label);
    }
    if (this.#ended || this.#session !== session) return;
    this.#attempt(() =>
      session.respond(call.id, {
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: outcome.text }],
        isError: !outcome.ok,
        timestamp: Date.now(),
      }),
    );
  }

  #setWorking(change: 1 | -1): void {
    const was = this.#running > 0;
    this.#running += change;
    const isWorking = this.#running > 0;
    if (isWorking !== was) this.#options.page.send({ type: "working", isWorking });
  }

  #ui(command: UiCommand): Promise<void> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle("The page did not answer."), UI_TIMEOUT_MS);
      const settle = (failure: string | null) => {
        clearTimeout(timer);
        this.#pendingUi.delete(id);
        if (failure === null) resolve();
        else reject(new Error(failure));
      };
      this.#pendingUi.set(id, settle);
      this.#options.page.send({ type: "ui", id, command });
    });
  }

  /**
   * Some providers finalize one utterance several times, and a tool can run in
   * the middle of one, so only what an utterance adds is kept.
   */
  #rememberHeard(): void {
    const heard = this.#heard;
    this.#heard = undefined;
    if (heard === undefined) return;
    const text = heard.text.trim();
    const kept = this.#kept?.itemId === heard.itemId ? this.#kept.text : "";
    const added = kept === "" ? text : text.startsWith(kept) ? text.slice(kept.length).trim() : "";
    if (added === "") return;
    this.#kept = { itemId: heard.itemId, text };
    this.#options.memory.add("user", added);
  }

  #attempt(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.#options.log.warn(`voice session refused a message: ${String(error)}`);
    }
  }
}
