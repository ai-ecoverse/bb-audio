# Where the orb comes from

These are the designer's. Don't edit them here: copy them again.

| File | Copied | From |
| --- | --- | --- |
| `orb.json`, `orb.shader` | 2026-12-31 | `apps/vision/Orb` in trieloff/bb at `177669e2f`, where they also draw the orb in the apps (bb thread `thr_mrt2cch7jx`) |
| `orb.js`, `orb.d.ts` | 2026-12-30, with the [local change](#local-change) below | the designer (bb thread `thr_ju444guv8b`) |
| `orb-subject.js`, `orb-subject.d.ts` | 2026-12-30 | the same |

New since the copy in v0.5.0: the shader can be alive. It then shows the voice it hears, gives way under a finger and
can be spun. `play` in `orb.json` has the times and sizes of that.

## Local change

The designer had no `orb.js` for the new shader, so it was changed here, as they proposed. It is to go back to them:

- `mount` takes `life`: asked in each frame for the shader's 88 numbers, or null while nothing is alive.
- The shader gets them as the uniform `lives`, four in a `vec4`, and `alive` says whether there are any.
- It is only alive while it listens or melts from or to that. No other state shows a voice, and the shader takes more
  steps for a living orb.
- How it opens (`opens`) is a constant and no longer a uniform. Without a GPU, the browser then compiles the shader in
  two thirds of the time.
- `spin` always stands still, as nothing here turns the orb.

## Made here

| File | What |
| --- | --- |
| `orb-play.ts` | The voice's part of the designer's `OrbPlay.swift` (`OrbVoice`), line by line: it makes the 64 heights of the skin from the microphone's wave. The fallback for a page without a wave (`fill`) and the fingers (`Dent`, `OrbTurn`) are left out. |
| `shader.ts` | The text of `orb.shader`, which bb's bundler cannot load. `node scripts/orb-modules.mjs` writes it. |
| `stills/*.png` | One picture of the sign and of each state, by day and night. `node scripts/orb-stills.mjs <folder with Playwright>` draws them. |
| `signs.ts` | The pictures of the sign as data URLs, for the button that starts a talk. `node scripts/orb-modules.mjs` writes it. |
| `stills.ts` | Those of the states, loaded only in a browser without WebGL 2. The same script writes it. |

After copying, run both scripts, the pictures first. A test fails while `shader.ts`, `signs.ts` or `stills.ts` differs
from its source.
