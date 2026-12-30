// Draws src/client/orb/stills/: the frame orb.js shows with Reduce Motion, for each state and for the app
// icon's sign, by day and night.
// Playwright is no dependency of the plugin. Install it anywhere, with its Chromium, and name that folder:
//   node scripts/orb-stills.mjs <folder with node_modules/playwright>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const [playwright] = process.argv.slice(2);
if (playwright === undefined) throw new Error("Usage: node scripts/orb-stills.mjs <folder with Playwright>");
const { chromium } = createRequire(join(resolve(playwright), "package.json"))("playwright");

const folder = new URL("../src/client/orb/", import.meta.url);
const read = (name) => readFileSync(new URL(name, folder), "utf8");
const source = `data:text/javascript;base64,${Buffer.from(read("orb.js")).toString("base64")}`;
/** As large as the control shows it. */
const SIDE = 56;
/** No talk is open when it is over, so the control never shows that. */
const STATES = ["connecting", "listening", "working", "speaking", "muted"];
/** What each picture is called, and what orb.js is told to draw. */
const PICTURES = { sign: { isHere: false }, ...Object.fromEntries(STATES.map((state) => [state, { state }])) };

mkdirSync(new URL("stills/", folder), { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 2, reducedMotion: "reduce" });
  await page.setContent(`<body style="margin:0;background:none"><canvas style="display:block;width:${SIDE}px;height:${SIDE}px">`);
  for (const [name, what] of Object.entries(PICTURES)) {
    for (const ground of ["day", "night"]) {
      const url = await page.evaluate(
        async ({ source, spec, shader, name, what, isDay }) => {
          const { mount } = await import(source);
          const canvas = document.querySelector("canvas").cloneNode();
          document.querySelector("canvas").replaceWith(canvas);
          // It draws at once, and its picture is gone after this frame.
          const orb = mount(canvas, { spec, shader, ...what, isDay: () => isDay });
          if (orb === null) throw new Error("This browser has no WebGL 2.");
          const flat = document.createElement("canvas");
          flat.width = flat.height = canvas.width;
          const context = flat.getContext("2d");
          context.drawImage(canvas, 0, 0);
          orb.stop();
          const { data } = context.getImageData(0, 0, flat.width, flat.height);
          const solid = data.filter((value, at) => at % 4 === 3 && value > 200).length;
          if (solid < data.length / 4 / 10) throw new Error(`The picture for ${name} is blank.`);
          return flat.toDataURL("image/png");
        },
        { source, spec: JSON.parse(read("orb.json")), shader: read("orb.shader"), name, what, isDay: ground === "day" },
      );
      writeFileSync(new URL(`stills/${name}-${ground}.png`, folder), Buffer.from(url.split(",")[1], "base64"));
    }
  }
} finally {
  await browser.close();
}
