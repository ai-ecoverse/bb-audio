# Showing the call in an app

An app that opens bb in a web view can show the voice conversation itself. The page keeps the microphone, the sound and the connection. The app gets everything there is to show, and sends commands. While it does, the plugin's own control on the page stays hidden, errors included.

## Taking over

Put an object at `window.bb.native.voice` before the page's own scripts run. Without it, nothing changes.

```js
window.bb.native.voice = {
  attach(controls) {
    // Called once, when the plugin is ready. Keep `controls`.
    return () => {
      // The plugin went away, for example for an update. It attaches again.
    };
  },
  update(call) {
    // The whole state, after every change.
  },
  setLevels({ input, output, wave }) {
    // Optional: how loud each side is, and the microphone's sound, about 15 times a second.
  },
};
```

If the app also has `bb.native.toolbar`, the plugin keeps its "Talk to DoubbleV" button there while no call runs, and takes it away during one.

## `setLevels`

| Field | |
| --- | --- |
| `input` | How loud the microphone is, 0 to 1. 0 while muted. |
| `output` | How loud bb's voice is, 0 to 1 |
| `wave` | The microphone's sound since the last call, to draw: 32 numbers from -1 to 1, oldest first. Left out while muted or without a microphone. |

For `wave`, the samples since the last call are split into 32 equal steps. Each number is the sample of its step that is farthest from 0, with its sign, not a mean. When there are fewer than 32 samples, zeros come before them, so without any new sound all 32 are 0.

The microphone delivers 40 ms at a time, so a `wave` usually covers 40 or 80 ms. If a call comes late, it covers the last 200 ms at most.

## `call`

| Field | |
| --- | --- |
| `state` | `idle`, `connecting`, `reconnecting`, `listening`, `thinking`, `speaking`, `ended` or `failed` |
| `muted` | The microphone is off. bb can still speak, so this is not a state of its own. |
| `reason` | Why the call ended or failed, as a sentence. Null when the user hung up. |
| `needsSettings` | The user has to change a setting first, such as a missing key. Offer `openSettings()`. |
| `hangsUpAt` | When the call ends unless somebody speaks. Null until it has been quiet for a minute. |
| `provider` | The name of the service, or null before it answers |
| `spend` | `{ at, seconds, cost, perMinute, weekBefore }`. Length and price in US dollars at the moment `at`; count on from there. `weekBefore` is what earlier calls cost since Monday, or null if unknown. Prices are estimates from the provider's list. |
| `subject` | `{ threadId, entryId }` of what the voice speaks about, or null. `entryId` is an entry of the Decisions plugin's `listQueue`, or null when it is about the thread as a whole. |
| `lines` | Everything said, oldest first: `{ id, role, text, ok }`. `role` is `user`, `agent` or `action`, which is something the voice did, with `ok`. A line's text changes while somebody speaks. The object of a line that did not change stays the same. At most 200. |
| `answers` | Answers the voice gave for the user: `{ id, entryId, label, to, undoUntil }`. Offer `undo(id)` until `undoUntil`. |

All times are milliseconds since 1970 on the clock of the device with the page. `ended` and `failed` stay until `dismiss()` or the next `start()`.

## `controls`

| Command | |
| --- | --- |
| `version` | 1. It changes when something here stops working as described. |
| `start({ device })` | Starts a call. Does nothing during one. `device` is optional; see [Devices](#devices). |
| `setMuted(muted)` | |
| `hangUp()` | |
| `sendText(text)` | Says something in writing. Answers `false` if no call is connected. It appears in `lines`. |
| `undo(answerId)` | Takes back an answer the voice gave, with what the user said about it. It then leaves `answers`. If it is too late, an `action` line with `ok: false` says so. |
| `noteAnswer(entryId, label, isUndone)` | Tells the voice what the user answered or took back on the screen, so that it goes on from there. It does not send the answer. If the user then says something about that entry, it goes to its thread with the entry quoted, or not at all if the answer is taken back first. |
| `dismiss()` | Clears `reason`. |
| `voices()` | Resolves to `{ provider, chosen, voices: [{ id, name, language }] }`. |
| `setVoice(id)` | From the next call on. |
| `openSettings()` | Opens the plugin's settings in the page. |

`voices()` and `setVoice()` reject when the server refuses or is out of reach.

## Devices

Some of what waits for the user can only be done on one kind of device, which the Decisions plugin's `listQueue` says in `devices`. Pass the one the user talks on, for example `start({ device: "car" })`: `iphone`, `ipad`, `mac`, `vision`, `watch` or `car`. The voice then counts and goes through only what can be done there or anywhere, and speaks of the rest when the user asks. In CarPlay that is `car`, not `iphone`.

On `iphone`, what is for the `watch` or the `car` counts too, because they go with it. It does not work the other way round: what is only for the `iphone` does not count on the `watch` or in the `car`. Every other device counts only what names it.

Without `device`, or with one that isn't in this list, the voice leaves nothing out. It holds for one call, so pass it each time. An app that opens the plugin's WebSocket itself sends the same field in its `start` message.

## Keys and passwords

The voice never takes them. When the subject is an entry of the kind `secret`, it says so, and the app shows the form.
