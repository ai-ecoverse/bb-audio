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
  const stills = pictures.map((name) => {
    const data = readFileSync(join(folder, "stills", name)).toString("base64");
    return `  "${basename(name, ".png")}": "data:image/png;base64,${data}",\n`;
  });
  return {
    "shader.ts": `${NOTE}export default ${JSON.stringify(shader)};\n`,
    "stills.ts": `${NOTE}const stills: Record<string, string> = {\n${stills.join("")}};\nexport default stills;\n`,
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const [name, text] of Object.entries(orbModules())) writeFileSync(join(folder, name), text);
}
