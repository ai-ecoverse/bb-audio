---
name: voice-control
description: Set up or troubleshoot talking to bb with the Audio plugin, including providers, API keys, voices, the talk and mute shortcut, and microphone access.
---

# Audio plugin

The Audio plugin adds a round button with a blue and green sign to bb. Pressing it, or Option+V (Alt+V elsewhere), starts a full-duplex voice conversation. During one, the small microphone in the control or the same shortcut mutes and unmutes, and a moving orb, which comes out of the sign, shows whether the voice connects, listens, works, speaks or is muted. While it listens, the user's own voice ripples it, unless the system asks for reduced motion; an orb that stays smooth while the user talks gets no sound from the microphone. If the Decisions plugin is installed, the orb mirrors the colour and pictures of the thread the talk is about; without it the orb stays blue and green. Say goodbye, ask the voice to hang up, or press the X. In an app with a toolbar for plugins, such as bb Vision, the button is in that toolbar instead of on the page, and holding it offers to hang up. An app that shows the call itself replaces the page's control; `docs/native-app.md` in the plugin's repository describes the interface. Shortcuts can be changed in bb's keyboard settings.

By voice the user can show, find, read, message, stop, archive and unarchive threads, open projects, start new threads, draft new threads for review, and dictate into the open message box. The user's page follows along. Opening a thread by voice also gives a one-sentence update on it. Names of other threads in a message, dictation, new thread or draft become thread mentions when exactly one thread fits; otherwise they stay plain text.

Starting a thread needs no confirmation: "start a thread", "kick off" or "have an agent do" something creates it at once in the project the user named, or the one on screen, with that project's default agent, model and environment. The screen stays where it is, and the voice says when the new thread finishes. When no project is named or on screen it asks which one. Saying "draft" or "prepare" instead fills in the new-thread screen for the user to send.

With a version of the Decisions plugin that has an answer queue, the voice goes through what waits for the user one by one, in the plugin's order, and answers for them: options, own words, permissions, plans, next steps and loose ends. Saying that one did or tried something from that list checks it off. An answer goes out after five seconds; "undo" takes it back until then. What the user says along with a check-off or a hand-back reaches the thread in one message, with the item quoted above it; "undo" takes that back too, and without such words a check-off stays silent. Remarks and questions about an item, also one settled earlier in the same conversation, go to its thread with the item quoted in the same way. The voice does not read the quote aloud. A Decisions plugin from before it could quote gets the words as a message of their own, without the quote. Without the queue it reads what waits and passes answers on as messages. It never takes keys or passwords: the thread or the app has a form for them. Several questions at once have to be answered on the screen.

An app that shows the call can say which device the user talks on. The voice then leaves out what the Decisions plugin lists only for other devices, and speaks of it when the user asks, for example "what waits on my other devices?". On the iPhone, what is for the Apple Watch or the car counts too, but not the other way round. The page's own button names no device, so there the voice leaves nothing out.

For everything else the voice runs `bb` commands, without asking for confirmation. It refuses those that print a credential: `bb access pair`, `bb plugin token` and `bb connect machine-code`. `bb plugin logs audio` shows which tool ran and for how long, but not its arguments.

## Settings

Change them in Settings → Installed plugins → Audio, or with `bb plugin config audio set <key> <value>`:

- `provider`: `openai` (GPT-Live), `xai` (Grok Voice) or `meta` (Muse Realtime Voice)
- `instructions`: extra guidance for the voice, up to 4000 characters
- `idleMinutes`: hang up after this much silence, 1 to 60; providers charge while a conversation is open

The voice is chosen below that form, where Listen plays a sample. Each provider keeps its own choice, and a new one starts with the next conversation. From the command line, with the input in a JSON file:

- `bb plugin rpc call audio voices --input-file <path>` with `{"provider":"openai"}` lists the voices and the chosen one; `{}` means the provider in use
- `bb plugin rpc call audio setVoice --input-file <path>` with `{"provider":"openai","voice":"marin"}` chooses one

`openaiApiKey`, `xaiApiKey` and `metaApiKey` are secrets. Ask the user to enter them in the settings page. Do not put a key on a command line or ask for it in chat.

## Spending

The control shows a conversation's length and estimated cost while it runs. The settings page shows today, this month and the total, including voice samples; `bb plugin rpc call audio spending` prints the same and this week. These are worked out from list prices, so the provider's bill can differ.

## Constraints

- Only Grok takes a word list for its speech recognition. It gets up to 100 names from projects and recent thread titles when a conversation starts. GPT-Live and Muse have no such option; names can go into `instructions` instead.
- Browsers allow a microphone only over https or on localhost. bb connect uses https.
- One conversation runs per bb. Starting one elsewhere moves it there, with its history.
- Transcripts from the last twelve hours seed the next conversation. "Forget past conversations" on the settings page deletes them all.

`bb plugin logs audio` shows provider errors. If the voice breaks off, look there for "the sound stopped": it says how often a reply ran out of sound on the way to the page. Without such a line the cause is on the device or at the provider.
