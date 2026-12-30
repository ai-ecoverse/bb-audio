// bb's bundler loads neither .shader nor .png files, so both go into TypeScript modules.
// Run `node scripts/orb-modules.mjs` after a change in src/client/orb/.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const folder = join(import.meta.dirname, "../src/client/orb");
const NOTE = "// Written by scripts/orb-modules.mjs. Do not edit.\n";

/** The text of each module, by its name in src/client/orb/. */
export function orbModules() {
  const shader = readFileSync(join(folder, "orb.shader"), "utf8");
  const pictures = readdirSync(join(folder, "stills")).filter((name) => name.endsWith(".png")).sort();
  const album = (name, isIn) => {
    const lines = pictures.filter(isIn).map((picture) => {
      const data = readFileSync(join(folder, "stills", picture)).toString("base64");
      return `  "${basename(picture, ".png")}": "data:image/png;base64,${data}",\n`;
    });
    return `${NOTE}const ${name}: Record<string, string> = {\n${lines.join("")}};\nexport default ${name};\n`;
  };
  const isSign = (picture) => picture.startsWith("sign-");
  return {
    "shader.ts": `${NOTE}export default ${JSON.stringify(shader)};\n`,
    // The idle button shows it on every page, so it is there from the start.
    "signs.ts": album("signs", isSign),
    "stills.ts": album("stills", (picture) => !isSign(picture)),
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const [name, text] of Object.entries(orbModules())) writeFileSync(join(folder, name), text);
}
