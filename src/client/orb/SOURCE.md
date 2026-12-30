# Where the orb comes from

`orb.js`, `orb.d.ts`, `orb-subject.js`, `orb-subject.d.ts`, `orb.json` and `orb.shader` are the designer's, copied on
2026-12-30. Their source will live in the DoubbleVision repo (bb thread `thr_mrt2cch7jx`), where the same shader also
draws the orb in the apps. Don't edit them here: copy them again from there.

New since the copy in v0.2.0:

- The orb comes out of the app icon's sign (`arrive`) and goes back into it (`leave`).
- Its metal mirrors what the talk is about (`mirror`), made by `orb-subject.js` from a colour and up to three pictures.
- Working is the turning sign, no longer a ring.
- `state` says how it begins. `design` is gone.

The rest is made here:

| File | What |
| --- | --- |
| `shader.ts` | The text of `orb.shader`, which bb's bundler cannot load. `node scripts/orb-modules.mjs` writes it. |
| `stills/*.png` | One picture of the sign and of each state, by day and night. `node scripts/orb-stills.mjs <folder with Playwright>` draws them. |
| `signs.ts` | The pictures of the sign as data URLs, for the button that starts a talk. `node scripts/orb-modules.mjs` writes it. |
| `stills.ts` | Those of the states, loaded only in a browser without WebGL 2. The same script writes it. |

After copying, run both scripts, the pictures first. A test fails while `shader.ts`, `signs.ts` or `stills.ts` differs
from its source.
