# Where the orb comes from

One place for each file:

- `orb.json` and `orb.shader` are shared: all surfaces draw with them, so their source is `apps/vision/Orb` in
  trieloff/bb. Don't edit them here; copy them again from there (bb thread `thr_mrt2cch7jx` keeps that source).
- `orb.js`, `orb.d.ts`, `orb-subject.js` and `orb-subject.d.ts` are used only by the browser, so bb-audio is their
  source from now on. Edit them here. The designer (bb thread `thr_ju444guv8b`) has finished and has no newer version.

| File | Copied | From |
| --- | --- | --- |
| `orb.json`, `orb.shader` | 2026-12-31 | `apps/vision/Orb` in trieloff/bb at `177669e2f` |
| `orb.js`, `orb.d.ts`, `orb-subject.js`, `orb-subject.d.ts` | 2026-12-30 | the designer; since 2026-12-31 owned here, with the [change for `life`](#change-for-life) below |

New since the copy in v0.5.0: the shader can be alive. It then shows the voice it hears, gives way under a finger and
can be spun. `play` in `orb.json` has the times and sizes of that.

## Change for `life`

The designer had no `orb.js` for the new shader, so it was changed here, and it stays here:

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
