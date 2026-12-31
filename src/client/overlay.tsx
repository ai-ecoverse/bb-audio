import {
  experimental_useActiveComposer,
  experimental_useCommandShortcut,
  type PluginComposerApi,
  useBbContext,
  useBbNavigate,
  useComposers,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { CONTROL_HOVER_TRANSITION } from "@/components/ui/motion";
import { cn } from "@/lib/utils";
import type { rpcContract } from "../../server.ts";
import type { Part, UiCommand } from "../shared/protocol.ts";
import { nativeToolbar, showInToolbar, showLevelInToolbar } from "./native-toolbar.ts";
import { nativeVoice, showInApp } from "./native-voice.ts";
import spec from "./orb/orb.json";
import { useOrbSubject } from "./orb-mirror.ts";
import { orbState, statusText } from "./orb-state.ts";
import { useIsPageVisible } from "./page.ts";
import { ProviderMark } from "./provider-mark.tsx";
import { formatClock, formatCost, spendAt } from "./spend.ts";
import { type Line, VoiceClient, type VoiceState } from "./voice-client.ts";
import { OrbSign, VoiceOrb } from "./voice-orb.tsx";

export const voice = new VoiceClient();
export const TOGGLE_COMMAND = "talk";

/** Parts as the message box takes them; it works out the places of mentions itself. */
const pills = (parts: Part[]) =>
  parts.map((part) => (typeof part === "string" ? part : { ...part, from: 0, to: part.label.length }));

/** Adds to the end of a message box, a space apart from what is already there. */
function append(composer: PluginComposerApi, parts: Part[]): void {
  const gap = composer.text === "" || /\s$/.test(composer.text) ? "" : " ";
  composer.insert([gap, ...pills(parts)], { at: "end" });
}

const newThreadComposer = (composers: readonly PluginComposerApi[]) =>
  composers.find(({ scope }) => scope.kind === "new-thread");

/** How long a draft waits for the new-thread screen to open. */
const DRAFT_WAIT_MS = 5000;

const POSITION_KEY = "bb-audio:position";
const DRAG_THRESHOLD = 6;
/** A gap this short between two sentences still counts as speaking. */
const PAUSE_MS = 700;
/** Clears the composer, which spans the bottom of the window on a phone. */
const DEFAULT_POSITION = { right: 16, bottom: 208 };

type Position = typeof DEFAULT_POSITION;

function storedPosition(): Position {
  try {
    const value = JSON.parse(localStorage.getItem(POSITION_KEY) ?? "null") as Partial<Position> | null;
    if (typeof value?.right === "number" && typeof value.bottom === "number") {
      return { right: value.right, bottom: value.bottom };
    }
  } catch {
    // Storage can be blocked or hold something else; the default place works.
  }
  return DEFAULT_POSITION;
}

/** Drag the control anywhere; a press that does not move stays a click. */
function useDraggable() {
  const [position, setPosition] = useState(storedPosition);
  const [isDragged, setIsDragged] = useState(false);
  const latest = useRef(position);
  const moved = useRef(false);
  latest.current = position;

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const from = { x: event.clientX, y: event.clientY, ...latest.current };
    moved.current = false;
    const move = ({ clientX, clientY }: PointerEvent) => {
      const dx = clientX - from.x;
      const dy = clientY - from.y;
      if (!moved.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved.current = true;
      setIsDragged(true);
      setPosition({ right: from.right - dx, bottom: from.bottom - dy });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!moved.current) return;
      setIsDragged(false);
      try {
        localStorage.setItem(POSITION_KEY, JSON.stringify(latest.current));
      } catch {
        // The place is kept until the page closes.
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }, []);

  const onClickCapture = useCallback((event: { stopPropagation(): void; preventDefault(): void }) => {
    if (!moved.current) return;
    moved.current = false;
    event.stopPropagation();
    event.preventDefault();
  }, []);

  // Clamped in CSS, so a place saved on a wide window stays reachable on a phone.
  const style: CSSProperties = {
    right: `clamp(8px, ${position.right}px, calc(100vw - 64px))`,
    bottom: `clamp(8px, ${position.bottom}px, calc(100dvh - 64px))`,
  };
  return { style, isDragged, onPointerDown, onClickCapture };
}

/** Whether the agent speaks. Also keeps the level in an app's toolbar up to date. */
function useSpeaking(active: boolean): boolean {
  const [speaking, setSpeaking] = useState(false);
  const isVisible = useIsPageVisible();
  useEffect(() => {
    if (!active || !isVisible) return;
    let frame = 0;
    let shown = 0;
    let lastSpoke = Number.NEGATIVE_INFINITY;
    const draw = () => {
      shown = Math.max(voice.level(), shown * 0.88);
      showLevelInToolbar(shown);
      const now = performance.now();
      if (voice.speaking()) lastSpoke = now;
      setSpeaking(now - lastSpoke < PAUSE_MS);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [active, isVisible]);
  return active && speaking;
}

/** Lets the conversation act in this window: show threads, open drafts, type. */
function useVoiceUi(): void {
  const navigate = useBbNavigate();
  const composer = experimental_useActiveComposer();
  const composers = useComposers();
  const { threadId, projectId } = useBbContext();
  const latest = useRef({ navigate, composer, composers });
  latest.current = { navigate, composer, composers };
  /** A draft for the new-thread screen, until that screen is open to take it. */
  const draft = useRef<{ parts: Part[]; until: number } | null>(null);

  useEffect(() => {
    const waiting = draft.current;
    if (waiting === null) return;
    const target = newThreadComposer(composers);
    if (Date.now() > waiting.until) draft.current = null;
    else if (target !== undefined) {
      draft.current = null;
      append(target, waiting.parts);
    }
  }, [composers]);

  useEffect(() => voice.setView({ threadId, projectId }), [threadId, projectId]);
  useEffect(() => {
    voice.setUi({
      run(command: UiCommand) {
        const ui = latest.current;
        switch (command.kind) {
          case "thread":
            ui.navigate.toThread(command.threadId);
            return;
          case "project":
            ui.navigate.toProject(command.projectId);
            return;
          case "compose": {
            // A draft adds to what the new-thread screen holds, so neither an
            // earlier draft nor what the user typed there is lost.
            const parts = command.parts ?? [command.prompt];
            ui.navigate.toCompose({
              focusPrompt: true,
              ...(command.projectId === undefined ? {} : { projectId: command.projectId }),
            });
            const open = newThreadComposer(ui.composers);
            if (open === undefined) draft.current = { parts, until: Date.now() + DRAFT_WAIT_MS };
            else append(open, parts);
            return;
          }
          case "insert": {
            if (ui.composer === null) throw new Error("No message box is open.");
            append(ui.composer, command.parts ?? [command.text]);
            return;
          }
        }
      },
    });
    return () => voice.setUi(null);
  }, []);
}

/** Hands the conversation to an app that shows it itself. */
function useNativeVoice(): boolean {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const latest = useRef({ rpc, navigate });
  latest.current = { rpc, navigate };
  const [app] = useState(nativeVoice);
  useEffect(() => {
    if (app === null) return;
    return showInApp(voice, app, {
      voices: () => latest.current.rpc.call("voices", {}),
      async setVoice(id) {
        const { rpc } = latest.current;
        const { providerId } = await rpc.call("voices", {});
        await rpc.call("setVoice", { provider: providerId, voice: id });
      },
      openSettings: () => latest.current.navigate.experimental_toSettings(),
    });
  }, [app]);
  return app !== null;
}

function Caption({ line }: { line: Line }) {
  if (line.role === "action") {
    return (
      <p className={cn("flex items-start gap-1.5 text-xs", line.ok ? "text-muted-foreground" : "text-destructive")}>
        <Icon name={line.ok ? "Check" : "TriangleAlert"} className="mt-0.5 size-3 shrink-0" aria-hidden />
        <span className="line-clamp-2 min-w-0">{line.text}</span>
      </p>
    );
  }
  return (
    <p className={cn("line-clamp-3 text-sm", line.role === "user" ? "text-muted-foreground" : "text-foreground")}>
      <span className="sr-only">{line.role === "user" ? "You: " : "DoubbleV: "}</span>
      {line.text}
    </p>
  );
}

interface SpendProps {
  spend: NonNullable<VoiceState["spend"]>;
  provider: VoiceState["provider"];
}

/** Who is called, for how long and at what cost, ticking every second. */
function Spend({ spend, provider }: SpendProps) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { cost, seconds } = spendAt(spend, now);
  return (
    <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
      <span className="flex items-center justify-end gap-1.5 text-sm text-foreground">
        {provider !== null && <ProviderMark {...provider} className="size-3.5" />}
        {formatClock(seconds)}
      </span>
      <span className="block" title="Estimated from the provider's list price">
        {formatCost(cost)}
      </span>
    </span>
  );
}

interface TalkRowProps {
  talk: { state: VoiceState; speaking: boolean };
  /** The shortcut that also mutes, for the button's name. */
  hint: string;
  ariaKeyshortcuts: string | undefined;
}

/** What stands next to the orb: the state in a word, the price and the buttons. */
function TalkRow({ talk: { state, speaking }, hint, ariaKeyshortcuts }: TalkRowProps) {
  const { phase, muted } = state;
  return (
    // As wide as in the open control, which uncovers it as it grows.
    <div className="flex w-[calc(var(--talk-width)-66px)] items-center gap-2">
      <span role="status" className="min-w-0 flex-1 truncate text-sm font-medium">
        {statusText(state, speaking)}
      </span>
      {state.spend !== null && (
        // The longer word for a lost connection needs the room of the mark on a small phone.
        <Spend spend={state.spend} provider={phase === "live" ? state.provider : null} />
      )}
      <span className="-ml-1 flex shrink-0">
        <Button
          variant="ghost"
          size="icon"
          className={cn("relative rounded-full", muted && "text-destructive aria-pressed:text-destructive")}
          aria-label={`${muted ? "Unmute" : "Mute"}${hint}`}
          aria-pressed={muted}
          aria-keyshortcuts={ariaKeyshortcuts}
          onClick={() => voice.toggle()}
        >
          <Icon name="Mic" className="size-5" aria-hidden />
          {muted && (
            <span aria-hidden className="pointer-events-none absolute h-6 w-0.5 -rotate-45 rounded-full bg-current" />
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full"
          aria-label="Hang up"
          onClick={() => voice.stop()}
        >
          <Icon name="X" className="size-5" aria-hidden />
        </Button>
      </span>
    </div>
  );
}

/** The control grows and closes as long as the orb takes to come out of the sign and to go back. */
const GROWTH = "duration-(--growth) ease-[ease-in-out] motion-reduce:transition-none";

export function VoiceOverlay() {
  useVoiceUi();
  const isInApp = useNativeVoice();
  const state = useSyncExternalStore(voice.subscribe, voice.state);
  const shortcut = experimental_useCommandShortcut(TOGGLE_COMMAND);
  const navigate = useBbNavigate();
  const { threadId } = useBbContext();
  const { style, isDragged, ...drag } = useDraggable();
  const { phase, muted } = state;
  const live = phase !== "idle";
  const speaking = useSpeaking(phase === "live" && !isInApp);
  useEffect(() => {
    // An app that shows the call has its own controls for it.
    if (isInApp && live) return;
    return showInToolbar(voice, { phase, muted });
  }, [phase, muted, isInApp, live]);

  /** From the tap until the orb is the sign again, a moment after the talk. */
  const [hasOrb, setHasOrb] = useState(false);
  if (live && !hasOrb) setHasOrb(true);
  // While the control closes, it still shows how the talk ended.
  const last = useRef({ state, speaking });
  if (live) last.current = { state, speaking };
  const talk = last.current;
  const subject = useOrbSubject(hasOrb && !isInApp ? (talk.state.subject?.threadId ?? threadId) : null);

  if (isInApp) return null;
  const hint = shortcut === null ? "" : ` (${shortcut.label})`;
  // The app has the button in its own toolbar, so only a talk or a notice is left to show.
  const isInToolbar = nativeToolbar() !== null;
  const notice = hasOrb ? null : state.notice;
  if (isInToolbar && !hasOrb && notice === null) return null;

  const { there, back } = spec.ways.opensInBrowser;
  const place = {
    ...style,
    ...(live ? { right: `min(${style.right}, calc(100vw - var(--talk-width) - 8px))` } : {}),
    "--talk-width": "min(20rem, calc(100vw - 1rem))",
    "--growth": `${live ? there : back}s`,
  } as CSSProperties;
  return (
    <div
      className={cn("fixed z-40 flex items-end gap-2", isDragged ? "transition-none" : cn("transition-[right]", GROWTH))}
      style={place}
      {...drag}
    >
      {notice !== null && (
        <div
          role="alert"
          className="flex max-w-[min(18rem,calc(100vw-6rem))] flex-col gap-2 rounded-lg border border-border bg-background p-3 text-sm shadow-lg"
        >
          <span>{notice.text}</span>
          <span className="flex gap-2">
            {notice.settings && (
              <Button
                size="sm"
                onClick={() => {
                  voice.dismiss();
                  navigate.experimental_toSettings();
                }}
              >
                Open settings
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => voice.dismiss()}>
              Dismiss
            </Button>
          </span>
        </div>
      )}
      {(hasOrb || !isInToolbar) && (
        <div
          {...(live ? { role: "region", "aria-label": "Voice conversation" } : {})}
          className={cn(
            "relative shrink-0 touch-none border border-border bg-background shadow-lg transition-[width,padding,border-radius]",
            // One that begins with a talk, as with an app's toolbar, grows as well.
            "starting:w-14 starting:rounded-[28px] starting:p-[5px]",
            GROWTH,
            live ? "w-(--talk-width) rounded-2xl p-3" : "w-14 rounded-[28px] p-[5px]",
          )}
        >
          {!live && (
            <button
              type="button"
              className={cn(
                "absolute inset-0 cursor-pointer rounded-[inherit] hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                CONTROL_HOVER_TRANSITION,
              )}
              aria-label={`Talk to DoubbleV${hint}`}
              aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
              onClick={() => voice.toggle()}
            />
          )}
          {/* A tap on the control while it closes is one on the button. */}
          <div inert={!live} className="relative">
            {hasOrb && talk.state.lines.length > 0 && (
              <div
                aria-live="polite"
                className={cn(
                  "grid transition-[grid-template-rows,opacity]",
                  GROWTH,
                  live ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="min-h-0 overflow-hidden">
                  {/* As wide as in the open control, so that no word moves while it closes. */}
                  <div className="flex max-h-50 w-[calc(var(--talk-width)-26px)] flex-col justify-end gap-1.5 overflow-hidden pb-2">
                    {talk.state.lines.slice(-3).map((line) => (
                      <Caption key={line.id} line={line} />
                    ))}
                  </div>
                </div>
              </div>
            )}
            {/* The drop and the icons line up with the text above, not the empty space around them. */}
            <div className={cn("flex items-center gap-2 transition-[margin]", GROWTH, live && "-ml-1 -mr-2")}>
              {hasOrb ? (
                <VoiceOrb
                  isOpen={live}
                  state={orbState(talk.state, talk.speaking)}
                  subject={subject}
                  levels={() => voice.levels()}
                  takeWave={() => voice.takeWave()}
                  onLeft={() => setHasOrb(false)}
                />
              ) : (
                <OrbSign />
              )}
              {hasOrb && (
                <div
                  className={cn(
                    "min-w-0 flex-1 overflow-x-clip transition-opacity starting:opacity-0",
                    GROWTH,
                    !live && "opacity-0",
                  )}
                >
                  <TalkRow talk={talk} hint={hint} ariaKeyshortcuts={shortcut?.ariaKeyshortcuts} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
