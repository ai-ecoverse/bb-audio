# bb-audio

Talk to [bb](https://getbb.app) the way you would talk to a colleague. bb-audio adds a full-duplex voice conversation to every bb window: you speak, it answers, and either side can interrupt. Ask for a thread and the window goes there. Dictate and the words land in the message box. It works wherever you can open your bb over HTTPS, including your phone through bb connect.

![Asking for a thread by voice: the window opens it while the voice answers](docs/screenshots/hero.png)

- "Show me the thread about the flaky checkout test."
- "Tell this thread to rebase and run the tests."
- "Archive it."
- "Dictate: please summarize the open issues."
- "What needs me?"
- "Pin this thread", "rename it to Release checklist", "how much of my usage is left?"

When you open a thread by voice, it says in a sentence how that thread stands and what it needs from you. Other threads you name in a message or dictation become links.

When a thread you messaged by voice finishes, the voice tells you what it wrote, in a sentence or two. Decision cards are read from the Decisions plugin when it is installed; otherwise the voice knows only which threads wait for an answer. A version of that plugin with an answer queue lets the voice go through everything that waits, one by one, and answer it for you. Each answer goes out after five seconds, and "undo" takes it back until then. What you say about something you check off or hand back goes to its thread with it, below that thing as a quote, and so does what you say about it before or after. In an app that says which device you talk on, it leaves out what can only be done on another one until you ask; on the iPhone, what is for the Apple Watch or the car counts too. It never takes a key or password by voice.

## Install

```sh
bb plugin install git:https://github.com/ai-ecoverse/bb-audio.git@^0.1.0
```

or from a checkout: `npm install && bb plugin install .`

Then open **Settings → Audio**, choose a provider and add its API key (see [Set up](#set-up)).

## Talk, mute, hang up

Press the round button with the blue and green sign, or <kbd>⌥</kbd><kbd>V</kbd> (<kbd>Alt</kbd><kbd>V</kbd>), to start talking. During a call, the small microphone or the same shortcut mutes and unmutes. Say goodbye or ask the voice to hang up. You can also press the cross. Drag the control anywhere; it remembers the place. Change the shortcut in **Settings → Keyboard**.

When a call starts, the sign opens into a drop of quicksilver, and the drop turns back into the sign when the call ends. In between it shows what the voice is doing: it ripples as you speak, turns as the sign while the voice works, and moves with the voice when it speaks.

The ripples are your own voice, as the microphone hears it. They run from the edge to the middle within a second: high ones when you are loud, wide ones for a deep sound, fine ones for a whistle. If the control says Listening and the drop stays smooth while you talk, the microphone does not hear you. If your system asks for reduced motion, the drop holds still and only fades in and out.

With the Decisions plugin installed, the drop mirrors the thread you talk about: up to three of the thread's own pictures, tinted in the thread's colour. That is the thread on screen until the voice turns to another one. In a thread without pictures it takes on the colour alone, and without the plugin or a thread it stays blue and green. The pictures go no further than your browser.

The control also shows the last few lines of the conversation, the provider, how long the call has lasted and what it has cost so far.

| | Dark | Light |
| --- | --- | --- |
| Idle | ![Idle](docs/screenshots/control-idle-dark.png) | ![Idle](docs/screenshots/control-idle-light.png) |
| A call starts | ![The sign opens into the drop while the control grows](docs/screenshots/control-opening-dark.png) | ![The sign opens into the drop while the control grows](docs/screenshots/control-opening-light.png) |
| Listening | ![Listening](docs/screenshots/control-listening-dark.png) | ![Listening](docs/screenshots/control-listening-light.png) |
| You speak | ![Rings run over the drop](docs/screenshots/control-ripples-dark.png) | ![Rings run over the drop](docs/screenshots/control-ripples-light.png) |
| Working | ![Working](docs/screenshots/control-working-dark.png) | ![Working](docs/screenshots/control-working-light.png) |
| Speaking | ![Speaking](docs/screenshots/control-speaking-dark.png) | ![Speaking](docs/screenshots/control-speaking-light.png) |
| Muted | ![Muted](docs/screenshots/control-muted-dark.png) | ![Muted](docs/screenshots/control-muted-light.png) |
| About a thread with these pictures | ![Three pictures of a harbor, and the drop mirroring them](docs/screenshots/control-mirror-dark.png) | ![Three pictures of a harbor, and the drop mirroring them](docs/screenshots/control-mirror-light.png) |

## The window follows you

Ask for a thread or a project by the name you would use, and the window opens it. The voice finds threads by their spoken title, prefers the ones you used recently when two titles fit about equally well, and asks which one you mean when it cannot tell. Before it archives or stops a thread whose name differs from what you said, it asks you to confirm. "This thread" and "it" mean the one on screen.

Ask it to start a thread, kick something off or have an agent do something, and it starts the thread at once in the project you named, or the one on screen, with that project's defaults. Your screen stays where it is, and you hear when the new thread finishes. Say "draft" instead and it opens the new-thread screen with the prompt filled in; you review it and press send.

## Dictation

Say "dictate" or "write" and the words go into the open message box, punctuated and without being sent.

![Dictated text in the message box, waiting to be sent](docs/screenshots/dictation.png)

## It runs bb for you

The voice has its own tools for threads, projects, dictation and decisions. For everything else it uses the `bb` command line, including the commands that plugins add: it looks a command up, then runs it. The control lists each command it ran, and a failed one in red. A command that takes longer than fifteen seconds keeps running, and you hear when it ends.

![The control listing the bb commands it ran to pin and rename a thread](docs/screenshots/commands.png)

Commands run as soon as you ask, without a confirmation, and with the same access you have in a terminal. That includes deleting threads and running programs, so a misheard request can do damage. Commands that print a sign-in code or token are refused, because their output would go to the voice provider.

## On your phone

It works on any device that can open your bb over HTTPS, including a phone through bb connect. On a phone the control sits above the message box, and the page asks to keep the screen on during a call, because a locked phone takes the microphone away. An app that shows bb and has a toolbar for plugins, such as [bb Vision](https://github.com/trieloff/bb/tree/feat/vision-pro-targets/apps/vision), gets the button there instead of on the page: tap it to talk and to mute, hold it to hang up. An app can also show the whole call itself, with captions, price and controls; see [docs/native-app.md](docs/native-app.md). One conversation runs at a time; starting one on a second device takes it over, with its history.

| Dark | Light |
| --- | --- |
| ![On a phone, dark](docs/screenshots/phone-dark.png) | ![On a phone, light](docs/screenshots/phone-light.png) |

## Set up

Open **Settings → Audio**, choose a provider, and add its API key.

| Provider | Model | List price | Key |
| --- | --- | --- | --- |
| OpenAI | GPT-Live | $0.05 a minute | [platform.openai.com](https://platform.openai.com/api-keys) |
| Grok | Grok Voice | about $0.08 a minute | [console.x.ai](https://console.x.ai) |
| Meta | Muse Realtime Voice | $0.02 a minute | [dev.meta.ai](https://dev.meta.ai) |

Below the form, pick a voice for that provider and press **Listen** to hear it introduce itself. The first time costs about a cent or less; after that the sample is played from your bb server. **Extra instructions** are told to the voice at the start of every conversation, for example names it should know.

| Dark | Light |
| --- | --- |
| ![Settings → Audio, dark](docs/screenshots/settings-dark.png) | ![Settings → Audio, light](docs/screenshots/settings-light.png) |

## What it costs

Providers charge for as long as a conversation is open, even when it is muted, so it hangs up after five minutes of silence. You can change that in the settings.

During a conversation, the control shows its length and cost so far. The cost is an estimate from the provider's list prices. When you hang up, the amount that pi-audio works out for the whole session is added to **Spending** in the settings, which shows today, this month and the total, voice samples included. Your provider's bill is what counts.

## Privacy

Your bb server connects to the provider, so API keys never reach the browser. While a conversation is open and not muted, microphone audio goes to the provider you chose. So do the titles and messages of threads you ask about, and the output of commands it runs. Grok also gets up to 100 names from your projects and recent thread titles at the start of a conversation, so that it spells them right. Audio is not stored. The transcript is kept on your bb server so that a new conversation can pick up the last twelve hours; **Forget past conversations** in the settings deletes it.

## How it works

The page streams 24 kHz PCM to the plugin over a WebSocket. The plugin runs the realtime session with [pi-audio](https://github.com/ai-ecoverse/pi-audio), carries out the tool calls through bb's SDK, and sends navigation and dictation back to the page. [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable) stores the conversation, so it survives a dropped connection, a server restart and a change of device.

## Develop

```sh
npm install
npm test
npm run typecheck
npm run build
bb plugin install .
```

The tests use fake providers and need no keys.

The screenshots come from a separate bb instance with invented projects and threads. Its voice provider was the test suite's fake session, so no provider was called: the spoken lines were scripted, while the control, the tools, the navigation and the commands were the plugin's own. The control in them was later drawn again, by the plugin's own code, on the same screens. The pictures of the harbor were drawn for this page.

## License

MIT
