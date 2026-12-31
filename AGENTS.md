# bb-audio

GitHub: https://github.com/ai-ecoverse/bb-audio
Package: `@ai-ecoverse/bb-plugin-audio` (not on npm; installs from git)
bb plugin id: `audio`
Marketplace: self-service listing via the `bb-plugin` topic and `vX.Y.Z` tags. `v0.1.0` exists. Never tag, publish or change the listing without asking the owner.

## Layout

| Path | What |
| --- | --- |
| `server.ts` | Plugin factory. |
| `src/server/` | The realtime `Conversation` (a pi-audio session), voice tools, the `bb` command runner, provider and voice lists, spending, memory. |
| `src/client/` | Microphone control overlay, settings page, audio capture and playback, WebSocket client. |
| `src/client/orb/` | The talking orb. `orb.json` and `orb.shader` are copied from trieloff/bb (shared with the apps); the browser files (`orb.js`, `orb-subject.js`, types) are edited here. Read its `SOURCE.md` before you change anything there. |
| `src/shared/` | Protocol and audio constants used by both sides. |
| `docs/native-app.md` | The interface for an app that shows the call itself. Keep it in step with `src/client/native-voice.ts`. |
| `skills/voice-control/` | The skill agents load for setup and troubleshooting. |
| `test/` | vitest with fake providers and a fake CLI. Tests never touch the network and need no keys. |

## Rules

- API keys stay on the server. Never log them or send them to the browser.
- The voice runs `bb` commands without asking and refuses the ones that print a credential. Keep that list in step with the skill when it changes.
- `@get-bb/plugin-sdk` is pinned exactly to the SDK the released bb ships. `pi-ai`, `pi-durable` and `chord` move together: a lone bump fails the typecheck.
- Refer to pi and pi-audio in plain text or by their own links; do not open issues or PRs on them from here.

## Verify

```sh
npm test
npm run typecheck
bb plugin build .
bb plugin install . --yes
```

Commits: conventional messages.
