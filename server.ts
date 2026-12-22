import { type BbPluginApi, defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { bbCli, type RunCli } from "./src/server/commands.ts";
import { Conversation, type Page } from "./src/server/conversation.ts";
import { backendInstructions, voiceInstructions } from "./src/server/instructions.ts";
import { openMemory } from "./src/server/memory.ts";
import {
  type Connect,
  connectProvider,
  type ProviderId,
  providers,
  registerProviders,
  voiceOptions,
} from "./src/server/providers.ts";
import { titleOf } from "./src/server/threads.ts";
import { MICROPHONE_WORKLET } from "./src/shared/microphone-worklet.ts";
import { clientMessageSchema, type ServerMessage } from "./src/shared/protocol.ts";

export const rpcContract = defineRpcContract({
  forget: { input: z.null(), output: z.object({ ok: z.literal(true) }) },
});

const openaiVoices = voiceOptions(providers.openai);
const xaiVoices = voiceOptions(providers.xai);
const metaVoices = voiceOptions(providers.meta);

/** The plugin, with the provider connection injectable for tests. */
export function createPlugin(connect: Connect = connectProvider, runCli?: RunCli) {
  return function plugin(bb: BbPluginApi): void {
    const settings = bb.settings.define({
      provider: {
        type: "select",
        label: "Voice provider",
        description: "Who you talk to. Each one needs its own API key below.",
        options: ["openai", "xai", "meta"],
        experimental_optionLabels: {
          openai: `${providers.openai.name} ($0.05 a minute)`,
          xai: `${providers.xai.name} (about $0.08 a minute)`,
          meta: `${providers.meta.name} ($0.02 a minute)`,
        },
        default: "openai",
      },
      openaiApiKey: { type: "string", label: providers.openai.keyLabel, secret: true },
      xaiApiKey: { type: "string", label: providers.xai.keyLabel, secret: true },
      metaApiKey: { type: "string", label: providers.meta.keyLabel, secret: true },
      openaiVoice: {
        type: "select",
        label: "OpenAI voice",
        options: openaiVoices.options,
        experimental_optionLabels: openaiVoices.labels,
        default: providers.openai.defaultVoice,
      },
      xaiVoice: {
        type: "select",
        label: "Grok voice",
        options: xaiVoices.options,
        experimental_optionLabels: xaiVoices.labels,
        default: providers.xai.defaultVoice,
      },
      metaVoice: {
        type: "select",
        label: "Meta voice",
        options: metaVoices.options,
        experimental_optionLabels: metaVoices.labels,
        default: providers.meta.defaultVoice,
      },
      instructions: {
        type: "string",
        label: "Extra instructions",
        description: "Told to the voice at the start of every conversation, such as names it should know.",
        experimental_multiline: true,
        experimental_schema: z.string().max(4000, "At most 4000 characters"),
        default: "",
      },
      idleMinutes: {
        type: "number",
        label: "Hang up after silence (minutes)",
        description: "Providers charge for as long as a conversation is open, even when muted.",
        experimental_schema: z.number().min(1).max(60),
        default: 5,
      },
    });

    const unregister = registerProviders();
    const memory = openMemory(bb.storage.experimental_directory(), (error) =>
      bb.log.warn(`voice memory could not be saved: ${String(error)}`),
    );
    let current: Conversation | undefined;

    async function converse(page: Page, view: { threadId: string | null; projectId: string | null }) {
      const values = await settings.get();
      const provider = providers[values.provider as ProviderId];
      const keys = { openai: values.openaiApiKey, xai: values.xaiApiKey, meta: values.metaApiKey };
      const voices = { openai: values.openaiVoice, xai: values.xaiVoice, meta: values.metaVoice };
      const apiKey = keys[provider.id]?.trim() ?? "";
      if (apiKey === "") {
        page.send({
          type: "ended",
          reason: "error",
          message: `Add your ${provider.keyLabel} in the Audio settings.`,
          needsSettings: true,
          cost: 0,
        });
        page.close();
        return undefined;
      }
      current?.end("replaced");
      const conversation: Conversation = new Conversation({
        sdk: bb.sdk,
        log: bb.log,
        page,
        provider,
        connect,
        apiKey,
        voice: voices[provider.id],
        instructions: voiceInstructions(values.instructions, provider.callsTools),
        backendInstructions: backendInstructions(values.instructions),
        memory,
        runCli: runCli ?? bbCli(bb.server.loopbackBaseUrl),
        idleMs: values.idleMinutes * 60_000,
        view,
        onEnd: () => {
          if (current === conversation) current = undefined;
        },
      });
      current = conversation;
      void conversation.run();
      return conversation;
    }

    bb.http.experimental_websocket("/voice", () => {
      let conversation: Conversation | undefined;
      let opening = false;
      let gone = false;
      return {
        async onMessage(socket, data) {
          if (typeof data !== "string") {
            conversation?.audio(data);
            return;
          }
          let json: unknown;
          try {
            json = JSON.parse(data);
          } catch {
            return;
          }
          const parsed = clientMessageSchema.safeParse(json);
          if (!parsed.success) return;
          if (parsed.data.type !== "start") {
            conversation?.receive(parsed.data);
            return;
          }
          if (opening) return;
          opening = true;
          const open = () => socket.readyState === 1;
          conversation = await converse(
            {
              send: (message: ServerMessage) => {
                if (open()) socket.send(JSON.stringify(message));
              },
              audio: (chunk) => {
                if (open()) socket.send(chunk);
              },
              close: () => {
                if (open()) socket.close(1000, "ended");
              },
            },
            parsed.data.view,
          );
          if (gone) conversation?.end("user");
        },
        onClose() {
          gone = true;
          conversation?.end("user");
        },
      };
    });

    bb.http.route(
      "GET",
      "/microphone.js",
      () =>
        new Response(MICROPHONE_WORKLET, {
          headers: { "content-type": "text/javascript", "cache-control": "no-cache" },
        }),
    );

    bb.rpc.register(rpcContract, {
      forget: async () => {
        await memory.forget();
        return { ok: true as const };
      },
    });

    bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
      current?.announce(thread.id, titleOf(thread), "finished", lastAssistantText);
    });
    bb.events.on("thread.failed", ({ thread, error }) => {
      current?.announce(thread.id, titleOf(thread), "failed", error);
    });

    bb.onDispose(async () => {
      current?.end("reload");
      unregister();
      await memory.close();
    });
  };
}

export default createPlugin();
