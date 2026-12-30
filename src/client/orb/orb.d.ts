export type OrbState = "connecting" | "listening" | "working" | "speaking" | "muted" | "over";

interface OrbOptions {
  /** What orb.json says. */
  spec: typeof import("./orb.json");
  /** The text of orb.shader. */
  shader: string;
  /** Asked in each frame: 0 to 1. */
  level?: () => number;
  /** Asked in each frame: whether the ground is light. */
  isDay?: () => boolean;
  design?: 1 | 2 | 3;
}

export interface Orb {
  set(state: OrbState): void;
  /** Also gives up the canvas's WebGL context, so a new orb needs a new canvas. */
  stop(): void;
}

/** Null without WebGL 2. Throws when the shader doesn't compile. */
export function mount(canvas: HTMLCanvasElement, options: OrbOptions): Orb | null;
