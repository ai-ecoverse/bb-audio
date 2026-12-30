import { type BbPluginApi, defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { bbCli, type RunCli } from "./src/server/commands.ts";
import { Conversation, type Page } from "./src/server/conversation.ts";
import { coverOf, coverSchema } from "./src/server/covers.ts";
import { backendInstructions, voiceInstructions } from "./src/server/instructions.ts";
import { openMemory } from "./src/server/memory.ts";
import {
  type Connect,
  connectProvider,
  type ProviderId,
  providers,
  registerProviders,
  PROVIDERS,
} from "./src/server/providers.ts";
import { Queue } from "./src/server/queue.ts";
import { openSpending } from "./src/server/spending.ts";
import { titleOf } from "./src/server/threads.ts";
import { sampleResponder, type Voice, voicesOf } from "./src/server/voices.ts";
import { MICROPHONE_WORKLET } from "./src/shared/microphone-worklet.ts";
import { clientMessageSchema, type ServerMessage, SPENDING_CHANNEL, type Start } from "./src/shared/protocol.ts";

const providerId = z.enum(PROVIDERS);
const voiceChoice = z.object({ provider: providerId, voice: z.string().min(1).max(200) }).strict();
const spent = z.object({ seconds: z.number(), cost: z.number() });

export const rpcContract = defineRpcContract({
  forget: { input: z.null(), output: z.object({ ok: z.literal(true) }) },
  voices: {
    experimental_description: "A provider's voices, and the one that is chosen. Without a provider, those of the one in use.",
    input: z.object({ provider: providerId.optional() }).strict(),
    output: z.object({
      provider: z.string(),
      providerId,
      chosen: z.string(),
      voices: z.array(z.object({ id: z.string(), name: z.string(), language: z.string().nullable() })),
    }),
  },
  setVoice: {
    experimental_description: "Choose the voice for a provider, from the next conversation on.",
    input: voiceChoice,
    output: z.object({ ok: z.literal(true) }),
  },
  cover: {
    experimental_description:
      "A thread's colour and its own best pictures, which the orb mirrors. Null without the Decisions plugin.",
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: coverSchema.nullable(),
  },
  spending: {
    experimental_description: "What voice conversations and samples have cost, in US dollars.",
    input: z.null(),
    output: z.object({
      today: spent,
      week: spent,
      month: spent,
      total: spent,
      providers: z.array(spent.extend({ name: z.string() })),
    }),
  },
});

/** The plugin, with the provider connection injectable for tests. */
export function createPlugin(connect: Connect = connectProvider, runCli?: RunCli) {
  return function plugin(bb: BbPluginApi): void {
    const settings = bb.settings.define({
      provider: {
        type: "select",
        label: "Voice provider",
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
      instructions: {
        type: "string",
        label: "Extra instructions",
        description: "Such as names it should know.",
        experimental_multiline: true,
        experimental_schema: z.string().max(4000, "At most 4000 characters"),
        default: "",
      },
      idleMinutes: {
        type: "number",
        label: "Hang up after silence (minutes)",
        description: "An open call costs money, even muted.",
        experimental_schema: z.number().min(1).max(60),
        default: 5,
      },
    });

    const unregister = registerProviders();
    const memory = openMemory(bb.storage.experimental_directory(), (error) =>
      bb.log.warn(`voice memory could not be saved: ${String(error)}`),
    );
    let current: Conversation | undefined;
    const spending = openSpending(bb.storage.kv, () => bb.realtime.publish(SPENDING_CHANNEL, null));
    const pay = (provider: ProviderId, paid: { seconds: number; cost: number }) =>
      spending
        .add(provider, paid)
        .catch((error) => bb.log.warn(`spending could not be saved: ${String(error)}`));
    const samples = sampleResponder(
      connect,
      () => bb.storage.experimental_directory(),
      (provider, paid) => void pay(provider.id, paid),
    );

    const findVoice = (provider: ProviderId, id: string | undefined): Voice | undefined =>
      voicesOf(providers[provider]).find((voice) => voice.id === id);
    const chosenVoice = async (provider: ProviderId): Promise<string> =>
      findVoice(provider, await bb.storage.kv.get<string>(`voice.${provider}`))?.id ??
      providers[provider].defaultVoice;
    const keyOf = async (provider: ProviderId): Promise<string> => {
      const values = await settings.get();
      const keys = { openai: values.openaiApiKey, xai: values.xaiApiKey, meta: values.metaApiKey };
      return keys[provider]?.trim() ?? "";
    };

    async function converse(page: Page, { view, showsCards, device }: Start) {
      const values = await settings.get();
      const provider = providers[values.provider as ProviderId];
      const [apiKey, voice, queue, weekBefore] = await Promise.all([
        keyOf(provider.id),
        chosenVoice(provider.id),
        Queue.open(bb.sdk, device),
        spending.summary().then(
          ({ week }) => week.cost,
          () => null,
        ),
      ]);
      if (apiKey === "") {
        page.send({
          type: "ended",
          reason: "error",
          message: `${provider.keyLabel} missing.`,
          needsSettings: true,
          cost: 0,
        });
        page.close();
        return undefined;
      }
      void current?.end("replaced");
      const conversation: Conversation = new Conversation({
        sdk: bb.sdk,
        log: bb.log,
        page,
        provider,
        connect,
        apiKey,
        voice,
        instructions: voiceInstructions(values.instructions, {
          callsTools: provider.callsTools,
          hasQueue: queue !== null,
          device,
        }),
        backendInstructions: backendInstructions(values.instructions, { hasQueue: queue !== null, device }),
        memory,
        runCli: runCli ?? bbCli(bb.server.loopbackBaseUrl),
        idleMs: values.idleMinutes * 60_000,
        view,
        queue,
        showsCards,
        device,
        weekBefore,
        onSpent: (paid) => void pay(provider.id, paid),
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
            parsed.data,
          );
          if (gone) void conversation?.end("user");
        },
        onClose() {
          gone = true;
          void conversation?.end("user");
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

    // POST, so that another site cannot make the browser order samples: bb checks its origin.
    bb.http.route("POST", "/sample", async (context) => {
      const refuse = (message: string, status: number) => Response.json({ message }, { status });
      const parsed = voiceChoice.safeParse(await context.req.json().catch(() => null));
      if (!parsed.success) return refuse("That is not a voice.", 400);
      const provider = providers[parsed.data.provider];
      const voice = findVoice(provider.id, parsed.data.voice);
      if (voice === undefined) return refuse(`${provider.name} has no such voice.`, 404);
      const apiKey = await keyOf(provider.id);
      if (apiKey === "") return refuse(`Add your ${provider.keyLabel} above to hear this voice.`, 409);
      try {
        return await samples.respond(provider, voice, apiKey);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        bb.log.warn(`${provider.name} sample: ${reason}`);
        return refuse(reason, 502);
      }
    });

    bb.rpc.register(rpcContract, {
      voices: async ({ provider }) => {
        const id = provider ?? ((await settings.get()).provider as ProviderId);
        return {
          provider: providers[id].name,
          providerId: id,
          chosen: await chosenVoice(id),
          voices: voicesOf(providers[id]),
        };
      },
      setVoice: async ({ provider, voice }) => {
        if (findVoice(provider, voice) === undefined) throw new Error("There is no such voice.");
        await bb.storage.kv.set(`voice.${provider}`, voice);
        return { ok: true as const };
      },
      cover: ({ threadId }) => coverOf(bb.sdk, threadId),
      spending: async () => {
        const { providers: paid, ...sums } = await spending.summary();
        return { ...sums, providers: paid.map(({ id, ...rest }) => ({ name: providers[id].name, ...rest })) };
      },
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
      samples.stop();
      await current?.end("reload");
      unregister();
      await memory.close();
    });
  };
}

export default createPlugin();
