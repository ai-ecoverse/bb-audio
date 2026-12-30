// The orb in the browser: one canvas with WebGL 2, from the same orb.shader and orb.json
// as the apps. mount() returns { set(state), stop() }; `level` is asked in each frame.

const NAMES = ["connecting", "listening", "working", "speaking", "muted", "over"];

const float = (value) => (Number.isInteger(value) ? `${value}.0` : String(value));

function prelude(spec) {
  const lines = ["#version 300 es", "precision highp float;", "#define atan2 atan"];
  for (const [name, state] of Object.entries(spec.states)) {
    lines.push(`#define LOOP_${name.toUpperCase()} ${float(Math.max(state.loop, 1))}`);
    lines.push(`#define GLOW_${name.toUpperCase()} ${float(state.glow)}`);
  }
  for (const [name, code] of Object.entries(spec.colors)) {
    const hex = Number.parseInt(code.slice(1), 16);
    lines.push(`#define ${name} vec3(${[16, 8, 0].map((n) => float(((hex >> n) & 255) / 255)).join(", ")})`);
  }
  return `${lines.join("\n")}\n`;
}

const MAIN = `
uniform vec4 what, how, early, late;
uniform float side;
out vec4 color;
void main() {
  Orb o;
  o.design = what.x; o.from = what.y; o.to = what.z; o.blend = what.w;
  o.time = how.x; o.day = how.y; o.small = how.z;
  o.fine = 2.0 / side / how.w;
  o.early = early; o.late = late;
  color = clamp(orb(o, (gl_FragCoord.xy / side * 2.0 - 1.0) / how.w), 0.0, 1.0);
}`;

function build(gl, spec, shader) {
  const program = gl.createProgram();
  const add = (type, source) => {
    const part = gl.createShader(type);
    gl.shaderSource(part, source);
    gl.compileShader(part);
    if (!gl.getShaderParameter(part, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(part));
    gl.attachShader(program, part);
  };
  add(gl.VERTEX_SHADER, `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`);
  add(gl.FRAGMENT_SHADER, prelude(spec) + shader + MAIN);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  return program;
}

/** Null without WebGL 2: show the still picture then. */
export function mount(canvas, { spec, shader, level = () => 0, isDay = () => false, design = 1 }) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power" });
  if (gl === null) return null;
  const program = build(gl, spec, shader);
  const at = (name) => gl.getUniformLocation(program, name);
  const [what, how, early, late, side] = ["what", "how", "early", "late", "side"].map(at);
  const points = canvas.clientWidth;
  const pixels = Math.round(points * Math.min(devicePixelRatio, 2));
  canvas.width = canvas.height = pixels;
  gl.viewport(0, 0, pixels, pixels);
  const size = points < 32 ? spec.sizes.small : points < 96 ? spec.sizes.medium : spec.sizes.full;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  let from = 0, to = 0, changed = -1, shown = 0, last = 0, kept = 0, timer = 0;
  const levels = new Array(8).fill(0);
  const began = performance.now();

  const paint = (time, blend, heard) => {
    gl.uniform4f(what, design, from, to, blend);
    gl.uniform4f(how, time % 12, isDay() ? 1 : 0, size.small, size.zoom);
    gl.uniform4f(early, ...heard.slice(0, 4));
    gl.uniform4f(late, ...heard.slice(4));
    gl.uniform1f(side, pixels);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const draw = () => {
    timer = 0;
    const state = spec.states[NAMES[to]];
    if (calm.matches) {
      from = to;
      paint(state.loop * state.still, 0, new Array(8).fill(0.5));
      return;
    }
    const time = (performance.now() - began) / 1000;
    // 30 a second are enough at this size.
    if (time - last < 0.03) { timer = requestAnimationFrame(draw); return; }
    const past = Math.min(0.1, time - last);
    last = time;
    const now = level();
    shown += (now - shown) * (1 - Math.exp(-past / (now > shown ? spec.level.attack : spec.level.release)));
    if (time - kept >= spec.level.spacing) { kept = time; levels.pop(); levels.unshift(shown); }
    levels[0] = shown;
    const x = Math.min(1, Math.max(0, (time - changed) / spec.change.seconds));
    if (x === 1) from = to;
    paint(time, x === 1 ? 0 : x * x * (3 - 2 * x), levels);
    // Muted and over cost nothing once they have settled.
    if (state.loop > 0 || x < 1) timer = requestAnimationFrame(draw);
  };

  draw();
  return {
    set(name) {
      const next = NAMES.indexOf(name);
      if (next < 0 || next === to) return;
      from = to;
      to = next;
      changed = (performance.now() - began) / 1000;
      if (timer === 0) timer = requestAnimationFrame(draw);
    },
    stop() {
      cancelAnimationFrame(timer);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
