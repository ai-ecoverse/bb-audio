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
  setLevels({ input, output }) {
    // Optional: how loud each side is, 0 to 1, about 15 times a second.
  },
};
```

If the app also has `bb.native.toolbar`, the plugin keeps its "Talk to DoubbleV" button there while no call runs, and takes it away during one.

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
| `start()` | Starts a call. Does nothing during one. |
| `setMuted(muted)` | |
| `hangUp()` | |
| `sendText(text)` | Says something in writing. Answers `false` if no call is connected. It appears in `lines`. |
| `undo(answerId)` | Takes back an answer the voice gave. It then leaves `answers`. If it is too late, an `action` line with `ok: false` says so. |
| `noteAnswer(entryId, label, isUndone)` | Tells the voice what the user answered or took back on the screen, so that it goes on from there. It does not send the answer. |
| `dismiss()` | Clears `reason`. |
| `voices()` | Resolves to `{ provider, chosen, voices: [{ id, name, language }] }`. |
| `setVoice(id)` | From the next call on. |
| `openSettings()` | Opens the plugin's settings in the page. |

`voices()` and `setVoice()` reject when the server refuses or is out of reach.

## Keys and passwords

The voice never takes them. When the subject is an entry of the kind `secret`, it says so, and the app shows the form.
