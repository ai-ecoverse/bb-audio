import { useEffect, useRef, useState } from "react";
import { mount, type Orb, type OrbState } from "./orb/orb.js";
import spec from "./orb/orb.json";
import shader from "./orb/shader.ts";
import { useIsDay, useIsPageVisible } from "./page.ts";

interface VoiceOrbProps {
  state: Exclude<OrbState, "over">;
  /** How loud each side is; asked in each frame. */
  levels(): { input: number; output: number };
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
export function VoiceOrb({ state, levels }: VoiceOrbProps) {
  const slot = useRef<HTMLSpanElement>(null);
  const orb = useRef<Orb | null>(null);
  const latest = useRef({ state, levels });
  latest.current = { state, levels };
  const [canDraw, setCanDraw] = useState(true);
  const isDay = useIsDay();
  const isVisible = useIsPageVisible();

  useEffect(() => {
    if (!isVisible) return;
    // A canvas whose context was given up cannot get another one.
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 size-full";
    slot.current!.append(canvas);
    // The orb starts out connecting. It is in its real state at once, and melts from there on.
    const change = { ...spec.change, seconds: 0.001 };
    const level = () => {
      const { state, levels } = latest.current;
      if (state !== "listening" && state !== "speaking") return 0;
      const { input, output } = levels();
      return Math.max(input, output);
    };
    let drawn: Orb | null = null;
    try {
      drawn = mount(canvas, { spec: { ...spec, change }, shader, level, isDay: () => isDay });
    } catch (error) {
      console.warn("The voice orb cannot be drawn.", error);
    }
    setCanDraw(drawn !== null);
    if (drawn === null) {
      canvas.remove();
      return;
    }
    const drawing = drawn;
    drawing.set(latest.current.state);
    orb.current = {
      set(next) {
        change.seconds = spec.change.seconds;
        drawing.set(next);
      },
      stop: drawing.stop,
    };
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
  useEffect(() => orb.current?.set(state), [state]);

  // The picture is larger than its place: the drop fills the place, and its glow goes over the edge.
  return (
    <span aria-hidden className="relative size-11 shrink-0">
      <span ref={slot} data-state={state} className="pointer-events-none absolute -inset-1.5">
        {!canDraw && <Still name={`${state}-${isDay ? "day" : "night"}`} />}
      </span>
    </span>
  );
}
