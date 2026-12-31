// The orb in the browser: one canvas with WebGL 2, from the same orb.shader and orb.json
// as the apps. `level` is asked in each frame. The talk's subject comes from orb-subject.js.

const NAMES = ["connecting", "listening", "working", "speaking", "muted", "over"];
const NONE = [0, 0, 0, 0];
const POURING = 1.1;

const float = (value) => (Number.isInteger(value) ? `${value}.0` : String(value));
const smooth = (x) => x * x * (3 - 2 * x);

function prelude(spec) {
  const lines = [
    "#version 300 es",
    "precision highp float;",
    "#define atan2 atan",
    "#define Picture sampler2D",
    "vec3 pictureAt(Picture picture, vec2 at) { return textureLod(picture, at, 0.0).rgb; }",
    `#define VOICE_STEPS ${spec.play.voice.steps}`,
    `#define TOUCHES ${spec.play.touch.most}`,
    // GLSL can't hand an array on by reference, so the numbers are a uniform and `Life` is only a name.
    "uniform vec4 lives[(VOICE_STEPS + TOUCHES * 6 + 3) / 4];",
    "#define Life int",
    "float lifeAt(Life life, int i) { return lives[i >> 2][i & 3]; }",
    // As a number and not a uniform, the compiler leaves out the way it never takes.
    `#define OPENS ${float(spec.ways.opensInBrowser.index)}`,
  ];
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
uniform vec4 what, how, early, late, above, below, aboveBefore, belowBefore;
uniform float side, melt, way, alive;
uniform sampler2D about;
out vec4 color;
void main() {
  Orb o;
  o.from = what.x; o.to = what.y; o.blend = what.z;
  o.time = how.x; o.day = how.y; o.small = how.z;
  o.fine = 2.0 / side / how.w;
  o.early = early; o.late = late;
  o.above = above; o.below = below; o.aboveBefore = aboveBefore; o.belowBefore = belowBefore; o.melt = melt;
  o.way = way; o.opens = OPENS;
  o.alive = alive; o.spin = vec4(0.0, 0.0, 0.0, 1.0); o.skin = 0.0; o.slope = vec2(0.0);
  color = clamp(orb(o, (gl_FragCoord.xy / side * 2.0 - 1.0) / how.w, about, 0), 0.0, 1.0);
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
export function mount(
  canvas,
  { spec, shader, state = "connecting", subject = null, isHere = true, level = () => 0, life = () => null, isDay = () => false },
) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power" });
  if (gl === null) return null;
  const program = build(gl, spec, shader);
  const at = Object.fromEntries(
    ["what", "how", "early", "late", "side", "above", "below", "aboveBefore", "belowBefore", "melt", "way", "alive", "lives"].map(
      (name) => [name, gl.getUniformLocation(program, name)],
    ),
  );
  const points = canvas.clientWidth;
  const pixels = Math.round(points * Math.min(devicePixelRatio, 2));
  canvas.width = canvas.height = pixels;
  gl.viewport(0, 0, pixels, pixels);
  const size = points < 32 ? spec.sizes.small : points < 96 ? spec.sizes.medium : spec.sizes.full;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const times = spec.ways.opensInBrowser;

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const name of ["MIN_FILTER", "MAG_FILTER"]) gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${name}`], gl.LINEAR);
  for (const name of ["WRAP_S", "WRAP_T"]) gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${name}`], gl.CLAMP_TO_EDGE);

  let from = NAMES.indexOf(state), to = from, wanted = from, changed = -1;
  let shown = 0, last = 0, kept = 0, timer = 0;
  let way = isHere ? 1 : 0, goal = way, arrived = [];
  let before = null, now = subject, next = subject, poured = -POURING;
  const levels = new Array(8).fill(0);
  const began = performance.now();
  const clock = () => (performance.now() - began) / 1000;

  /** What it was about on the left, what it's about now on the right. */
  const hang = () => {
    const both = document.createElement("canvas");
    const pictures = [before?.picture, now?.picture];
    const side = pictures.find((picture) => picture)?.width ?? 1;
    both.width = side * 2;
    both.height = side;
    const context = both.getContext("2d");
    pictures.forEach((picture, index) => picture && context.drawImage(picture, index * side, 0));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, both);
  };
  hang();

  const colour = (name, value, last) => gl.uniform4f(at[name], ...(value ? [...value, last] : NONE));

  const paint = (time, blend, heard, melt, step, skin = null) => {
    gl.uniform4f(at.what, from, to, blend, 0);
    gl.uniform4f(at.how, time % 12, isDay() ? 1 : 0, size.small, size.zoom);
    gl.uniform4f(at.early, ...heard.slice(0, 4));
    gl.uniform4f(at.late, ...heard.slice(4));
    gl.uniform1f(at.side, pixels);
    colour("above", now?.above, 1);
    colour("below", now?.below, now?.picture ? 1 : 0);
    colour("aboveBefore", before?.above, 1);
    colour("belowBefore", before?.below, before?.picture ? 1 : 0);
    gl.uniform1f(at.melt, melt);
    gl.uniform1f(at.way, step);
    gl.uniform1f(at.alive, skin === null ? 0 : 1);
    if (skin !== null) gl.uniform4fv(at.lives, skin);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const travel = (past, seconds) => {
    way = Math.min(1, Math.max(0, way + (goal > way ? past : -past) / seconds));
    if (way !== goal) return;
    for (const done of arrived.splice(0)) done();
  };

  const drawCalm = (time) => {
    const past = Math.min(0.1, time - last);
    last = time;
    from = to;
    if (next !== now || before !== null) {
      [before, now] = [null, next];
      hang();
    }
    if (way !== goal) travel(past, spec.ways.calmFade);
    const { loop, still } = spec.states[NAMES[to]];
    const heard = new Array(8).fill(0.5);
    if (way === 0 || way === 1) {
      paint(loop * still, 0, heard, 1, way);
      return;
    }
    // The icon's sign and the orb, one fading into the other.
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE);
    for (const step of [0, 1]) {
      gl.blendColor(0, 0, 0, step === 1 ? smooth(way) : 1 - smooth(way));
      paint(loop * still, 0, heard, 1, step);
    }
    gl.disable(gl.BLEND);
    timer = requestAnimationFrame(draw);
  };

  const draw = () => {
    timer = 0;
    const time = clock();
    if (calm.matches) return drawCalm(time);
    // 30 a second are enough at this size.
    if (time - last < 0.03) { timer = requestAnimationFrame(draw); return; }
    const past = Math.min(0.1, time - last);
    last = time;
    const heard = level();
    const skin = life();
    shown += (heard - shown) * (1 - Math.exp(-past / (heard > shown ? spec.level.attack : spec.level.release)));
    if (time - kept >= spec.level.spacing) { kept = time; levels.pop(); levels.unshift(shown); }
    levels[0] = shown;
    const x = Math.min(1, Math.max(0, (time - changed) / spec.change.seconds));
    if (x === 1) from = to;
    // One subject pours in after the other.
    if (next !== now && time - poured >= POURING) {
      [before, now, poured] = [now, next, time];
      hang();
    }
    const melt = Math.min(1, (time - poured) / POURING);
    if (way !== goal) travel(past, goal > way ? times.there : times.back);
    // Only listening shows a voice. Without touches the others are the same picture, for less.
    const hears = [from, to].includes(NAMES.indexOf("listening"));
    paint(time, x === 1 ? 0 : smooth(x), levels, smooth(melt), way, hears ? skin : null);
    // The icon's sign costs nothing, and neither do muted and over once they have settled.
    const moves = way > 0 && (spec.states[NAMES[to]].loop > 0 || x < 1 || melt < 1);
    if (moves || way !== goal || next !== now) timer = requestAnimationFrame(draw);
  };

  const wake = () => {
    if (timer !== 0) return;
    last = Math.max(last, clock() - 0.034);
    timer = requestAnimationFrame(draw);
  };

  const become = (index) => {
    if (index === to) return;
    [from, to, changed] = [to, index, clock()];
    wake();
  };

  /** Done once it's there, or once it turns round on its way. */
  const go = (where) =>
    new Promise((done) => {
      for (const other of arrived.splice(0)) other();
      // As the sign it has no state to melt from.
      if (way === 0) from = to = wanted;
      goal = where;
      if (goal === 1 && NAMES[wanted] !== "over") become(wanted);
      if (way === goal) return done();
      arrived.push(done);
      wake();
    });

  last = -1;
  draw();
  return {
    set(name) {
      const index = NAMES.indexOf(name);
      if (index < 0) return;
      wanted = index;
      // On its way back it stays what it was: the talk is over by then.
      if (goal === 1) become(index);
    },
    /** What the talk is about, from orb-subject.js, or null. */
    mirror(subject) {
      next = subject;
      wake();
    },
    arrive: () => go(1),
    leave: () => go(0),
    stop() {
      cancelAnimationFrame(timer);
      timer = -1;
      for (const done of arrived.splice(0)) done();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
