import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OrbSubject } from "./orb/orb-subject.js";
import { mount, type Orb, type OrbState } from "./orb/orb.js";
import spec from "./orb/orb.json";
import shader from "./orb/shader.ts";
import signs from "./orb/signs.ts";
import { useIsDay, useIsPageVisible } from "./page.ts";

interface VoiceOrbProps {
  /** Once the talk is over, the orb turns back into the icon's sign and then calls `onLeft`. */
  isOpen: boolean;
  state: Exclude<OrbState, "over">;
  /** What the talk is about, or null for the icon's own colours. */
  subject: OrbSubject | null;
  /** How loud each side is; asked in each frame. */
  levels(): { input: number; output: number };
  onLeft(): void;
}

/** The picture is larger than its place: the drop fills the place, and its glow goes over the edge. */
function Place({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden className="pointer-events-none relative size-11 shrink-0">
      <span className="absolute -inset-1.5">{children}</span>
    </span>
  );
}

/** The app icon's sign, which the orb comes out of. A picture, so that no canvas waits for a talk. */
export function OrbSign() {
  const isDay = useIsDay();
  return (
    <Place>
      <img src={signs[`sign-${isDay ? "day" : "night"}`]} alt="" className="size-full" />
    </Place>
  );
}

/** The picture for a browser that cannot draw the orb. */
function Still({ name }: { name: string }) {
  const [stills, setStills] = useState<Record<string, string>>({});
  useEffect(() => {
    let isGone = false;
    void import("./orb/stills.ts").then(({ default: loaded }) => {
      if (!isGone) setStills(loaded);
    });
    return () => {
      isGone = true;
    };
  }, []);
  return stills[name] === undefined ? null : <img src={stills[name]} alt="" className="size-full" />;
}

/** The talk as a drop of quicksilver. The status word next to it says the same. */
export function VoiceOrb({ isOpen, state, subject, levels, onLeft }: VoiceOrbProps) {
  const slot = useRef<HTMLSpanElement>(null);
  const orb = useRef<Orb | null>(null);
  /** Whether it has come out of the sign. A new canvas then begins with the drop. */
  const hasArrived = useRef(false);
  const latest = useRef({ state, subject, levels, onLeft });
  latest.current = { state, subject, levels, onLeft };
  const [canDraw, setCanDraw] = useState(true);
  const isDay = useIsDay();
  const isVisible = useIsPageVisible();

  // Before the browser paints, so that the canvas takes the sign's place without a gap.
  useLayoutEffect(() => {
    if (!isVisible) return;
    // A canvas whose context was given up cannot get another one.
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 size-full";
    slot.current!.append(canvas);
    const level = () => {
      const { state, levels } = latest.current;
      if (state !== "listening" && state !== "speaking") return 0;
      const { input, output } = levels();
      return Math.max(input, output);
    };
    const { state, subject } = latest.current;
    let drawn: Orb | null = null;
    try {
      drawn = mount(canvas, {
        spec,
        shader,
        state,
        subject,
        isHere: hasArrived.current,
        level,
        isDay: () => isDay,
      });
    } catch (error) {
      console.warn("The voice orb cannot be drawn.", error);
    }
    setCanDraw(drawn !== null);
    if (drawn === null) {
      canvas.remove();
      return;
    }
    const drawing = drawn;
    orb.current = drawing;
    const stop = () => {
      canvas.removeEventListener("webglcontextlost", lose);
      orb.current = null;
      drawing.stop();
      canvas.remove();
    };
    const lose = () => {
      stop();
      setCanDraw(false);
    };
    canvas.addEventListener("webglcontextlost", lose);
    return () => {
      if (orb.current !== null) stop();
    };
  }, [isDay, isVisible]);

  // Before the state below: on its way back the orb keeps the one it had.
  useLayoutEffect(() => {
    hasArrived.current = isOpen;
    if (isOpen) {
      void orb.current?.arrive();
      return;
    }
    // A talk that starts meanwhile turns it round, which settles this too.
    let isOver = true;
    void Promise.resolve(orb.current?.leave()).then(() => {
      if (isOver) latest.current.onLeft();
    });
    return () => {
      isOver = false;
    };
  }, [isOpen]);
  useEffect(() => orb.current?.set(state), [state]);
  useEffect(() => orb.current?.mirror(subject), [subject]);

  return (
    <Place>
      <span ref={slot} data-state={state} className="absolute inset-0">
        {!canDraw && <Still name={`${state}-${isDay ? "day" : "night"}`} />}
      </span>
    </Place>
  );
}
