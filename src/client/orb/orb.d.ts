import type { OrbSubject } from "./orb-subject.js";

export type OrbState = "connecting" | "listening" | "working" | "speaking" | "muted" | "over";

interface OrbOptions {
  /** What orb.json says. */
  spec: typeof import("./orb.json");
  /** The text of orb.shader. */
  shader: string;
  /** What it is from the start, without a melt. */
  state?: OrbState;
  /** What the talk is about from the start. */
  subject?: OrbSubject | null;
  /** False to begin as the app icon's sign; `arrive()` then opens it. */
  isHere?: boolean;
  /** Asked in each frame: 0 to 1. */
  level?: () => number;
  /** Asked in each frame: the numbers of the shader's `Life`, or null while nothing is alive. */
  life?: () => Float32Array | null;
  /** Asked in each frame: whether the ground is light. */
  isDay?: () => boolean;
}

export interface Orb {
  set(state: OrbState): void;
  /** Another one pours in; the same object changes nothing. */
  mirror(subject: OrbSubject | null): void;
  /** Out of the icon's sign, from wherever it is. Settles once it's there, turns round or stops. */
  arrive(): Promise<void>;
  /** Back into the sign. It keeps the state it had. */
  leave(): Promise<void>;
  /** Also gives up the canvas's WebGL context, so a new orb needs a new canvas. */
  stop(): void;
}

/** Null without WebGL 2. Throws when the shader doesn't compile. */
export function mount(canvas: HTMLCanvasElement, options: OrbOptions): Orb | null;
