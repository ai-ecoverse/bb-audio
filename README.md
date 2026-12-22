# bb-audio

Talk to [bb](https://getbb.app). bb-audio adds a full-duplex voice conversation to every bb window: you speak, it answers, and either side can interrupt. The window follows what you ask for.

- "Show me the thread Project Manager."
- "Tell this thread to rebase and run the tests."
- "Archive it."
- "Dictate: please summarize the open issues."
- "What needs me?"
- "Pin this thread", "rename it to Release checklist", "how much of my usage is left?"

When you open a thread by voice, it says in a sentence how that thread stands and what it needs from you. Other threads you name in a message or dictation become links.

When a thread you messaged by voice finishes, the voice tells you what it wrote, in a sentence or two. Decision cards are read from the Decisions plugin when it is installed; otherwise the voice knows only which threads wait for an answer.

## Use

Press the microphone button, or <kbd>⌥</kbd><kbd>V</kbd> (<kbd>Alt</kbd><kbd>V</kbd>), to start talking. Press it again to mute and unmute. The cross hangs up. Drag the button to move it. Change the shortcut in **Settings → Keyboard**.

It works on any device that can open your bb over HTTPS, including a phone through bb connect. One conversation runs at a time, and starting one on a second device takes it over.

## What it can do

The voice has its own tools for threads, projects, dictation and decisions. For everything else it uses the `bb` command line, including the commands that plugins add: it looks a command up, then runs it.

Commands run as soon as you ask, without a confirmation, and with the same access you have in a terminal. That includes deleting threads and running programs, so a misheard request can do damage. The control shows each command it ran. Commands that print a sign-in code or token are refused, because their output would go to the voice provider.

## Set up

Open **Settings → Audio**, choose a provider, and add its API key.

| Provider | Model | Key |
| --- | --- | --- |
| OpenAI | GPT-Live | [platform.openai.com](https://platform.openai.com/api-keys) |
| Grok | Grok Voice | [console.x.ai](https://console.x.ai) |
| Meta | Muse Realtime Voice | [dev.meta.ai](https://dev.meta.ai) |

Below the form, pick a voice for that provider and press **Listen** to hear it introduce itself. The first time costs about a cent or less; after that the sample is played from your bb server.

## What it costs

Providers charge for as long as a conversation is open, even when it is muted, so it hangs up after five minutes of silence. You can change that in the settings.

During a conversation, the control shows its length and cost so far. The cost is an estimate from the provider's list prices. When you hang up, the amount that pi-audio works out for the whole session is added to **Spending** in the settings, which shows today, this month and the total. Your provider's bill is what counts.

## Privacy

Your bb server connects to the provider, so API keys never reach the browser. While a conversation is open and not muted, microphone audio goes to the provider you chose. So do the titles and messages of threads you ask about, and the output of commands it runs. Grok also gets up to 100 names from your projects and recent thread titles at the start of a conversation, so that it spells them right. Audio is not stored. The transcript is kept on your bb server so that a new conversation can pick up the last twelve hours; **Forget past conversations** in the settings deletes it.

## How it works

The page streams 24 kHz PCM to the plugin over a WebSocket. The plugin runs the realtime session with [pi-audio](https://github.com/ai-ecoverse/pi-audio), carries out the tool calls through bb's SDK, and sends navigation and dictation back to the page. [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable) stores the conversation, so it survives restarts and moves between devices.

## Develop

```sh
npm install
npm test
npm run typecheck
npm run build
bb plugin install .
```

The tests use fake providers and need no keys.

## License

MIT
