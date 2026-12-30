// What the talk is about, as the orb's metal mirrors it. The same as OrbSubject.swift in the app.

const SIDE = 40;
const WEIGHTS = [0.299, 0.587, 0.114];
const light = (c) => c[0] * WEIGHTS[0] + c[1] * WEIGHTS[1] + c[2] * WEIGHTS[2];
const clamp = (x) => Math.min(1, Math.max(0, x));

/** From OKLCH; a colour the screen can't show is only weaker. */
function rgb(lightness, chroma, hue) {
  const [x, y] = [Math.cos((hue * Math.PI) / 180), Math.sin((hue * Math.PI) / 180)];
  for (let c = chroma; ; c -= 0.002) {
    const [a, b] = [c * x, c * y];
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const parts = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (c <= 0 || parts.every((part) => part >= 0 && part <= 1)) {
      return parts.map(clamp).map((v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    }
  }
}

/** Each place with some of those beside it. */
function soften(colours, step, along) {
  const before = colours.map((c) => [...c]);
  for (let i = 0; i < colours.length; i++) {
    const place = Math.floor(i / step) % along;
    const left = before[place > 0 ? i - step : i], right = before[place < along - 1 ? i + step : i];
    colours[i] = before[i].map((v, part) => v * 0.5 + (left[part] + right[part]) * 0.25);
  }
}

/** Up to three pictures as in the thread's header, evenly bright, and what's grey in the thread's colour. */
function surroundings(pictures, tint) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIDE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingQuality = "high";
  const wide = SIDE * 0.6, rest = SIDE * 0.4, half = SIDE / 2;
  const places = [
    [[0, 0, SIDE, SIDE]],
    [[0, 0, wide, SIDE], [wide, 0, rest, SIDE]],
    [[0, 0, wide, SIDE], [wide, 0, rest, half], [wide, half, rest, half]],
  ][Math.min(pictures.length, 3) - 1];
  places.forEach(([x, y, width, height], index) => {
    const picture = pictures[index];
    const [w, h] = [picture.naturalWidth ?? picture.width, picture.naturalHeight ?? picture.height];
    const factor = Math.max(width / w, height / h);
    context.save();
    context.beginPath();
    context.rect(x, y, width, height);
    context.clip();
    // Of a tall one rather its upper part.
    context.drawImage(picture, x + (width - w * factor) / 2, y + (height - h * factor) * 0.42, w * factor, h * factor);
    context.restore();
  });
  const image = context.getImageData(0, 0, SIDE, SIDE);
  const count = SIDE * SIDE;
  const colours = Array.from({ length: count }, (_, i) => [0, 1, 2].map((part) => image.data[i * 4 + part] / 255));
  const sorted = colours.map(light).sort((a, b) => a - b);
  const mean = sorted.reduce((sum, v) => sum + v, 0) / count;
  const range = Math.max(sorted[count - 1 - count / 20] - sorted[count / 20], 0.25);
  const tone = Math.max(light(tint), 0.05);
  for (const [i, c] of colours.entries()) {
    const old = light(c);
    const bright = Math.min(1, Math.max(0.06, ((old - mean) / range) * 0.85 + 0.62));
    const share = 0.62 * Math.max(0, 1 - (Math.max(...c) - Math.min(...c)) * 2.6);
    colours[i] = c.map((v, part) => {
      const strong = bright + (v - old) * 1.35;
      return clamp(strong + ((tint[part] / tone) * bright - strong) * share);
    });
  }
  soften(colours, 1, SIDE);
  soften(colours, SIDE, SIDE);
  colours.forEach((c, i) => image.data.set([...c.map((v) => Math.round(v * 255)), 255], i * 4));
  context.putImageData(image, 0, 0);
  return canvas;
}

/**
 * For a thread with this hue, from 0 to 359, and up to three loaded pictures, the best first. They
 * have to come from this origin, or the canvas can't be read. Make it once for a thread and keep it.
 */
export function orbSubject(hue, pictures = []) {
  const above = rgb(0.7, 0.13, hue);
  return { above, below: rgb(0.76, 0.12, hue + 38), picture: pictures.length > 0 ? surroundings(pictures, above) : null };
}
