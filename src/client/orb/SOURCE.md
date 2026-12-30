# Where the orb comes from

`orb.js`, `orb.json` and `orb.shader` are the designer's, design 1 ("Quicksilver"), copied on 2026-12-30. Their source
will live in the DoubbleVision repo (bb thread `thr_mrt2cch7jx`), where the same shader also draws the orb in the apps.
Don't edit them here: copy them again from there.

The rest is made here:

| File | What |
| --- | --- |
| `orb.d.ts` | Types for `orb.js`, by hand. |
| `shader.ts` | The text of `orb.shader`, which bb's bundler cannot load. `node scripts/orb-modules.mjs` writes it. |
| `stills/*.png` | One picture for each state, by day and night, for browsers without WebGL 2. `node scripts/orb-stills.mjs <folder with Playwright>` draws them. |
| `stills.ts` | The same pictures as data URLs, loaded only when needed. `node scripts/orb-modules.mjs` writes it. |

After copying, run both scripts, the pictures first. A test fails while `shader.ts` or `stills.ts` differs from its source.
