import {
  experimental_useCommandShortcut,
  useRealtime,
  useRpc,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { rpcContract } from "../../server.ts";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SettingsList, SettingsListItem, SettingsListMessage } from "@/components/ui/settings-section";
import { SPENDING_CHANNEL } from "../shared/protocol.ts";
import { TOGGLE_COMMAND, voice as conversation } from "./overlay.tsx";
import { playSample } from "./sample-player.ts";
import { formatCost, formatMinutes } from "./spend.ts";

type ProviderId = "openai" | "xai" | "meta";
interface Voices {
  provider: string;
  chosen: string;
  voices: Array<{ id: string; name: string; language: string | null }>;
}

const explain = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The voices of the provider that is chosen in the form above, one of them to pick and to hear. */
export function VoiceSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const { values } = useSettings();
  const provider = values?.provider as ProviderId | undefined;
  const [voices, setVoices] = useState<Voices | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sample, setSample] = useState<"loading" | "playing" | null>(null);
  const playing = useRef<AbortController | null>(null);
  const calling = useSyncExternalStore(conversation.subscribe, () => conversation.state().phase !== "idle");

  const hush = useCallback(() => {
    playing.current?.abort();
    playing.current = null;
    setSample(null);
  }, []);

  useEffect(() => {
    if (provider === undefined) return;
    let stale = false;
    setVoices(null);
    setError(null);
    rpc.call("voices", { provider }).then(
      (next) => !stale && setVoices(next),
      (reason: unknown) => !stale && setError(explain(reason)),
    );
    return () => {
      stale = true;
      hush();
    };
  }, [rpc, provider, hush]);

  const choose = async (chosen: string) => {
    if (provider === undefined || voices === null) return;
    hush();
    setError(null);
    setVoices({ ...voices, chosen });
    try {
      await rpc.call("setVoice", { provider, voice: chosen });
    } catch (reason) {
      setVoices(voices);
      setError(explain(reason));
    }
  };

  const listen = async () => {
    if (provider === undefined || voices === null) return;
    const abort = new AbortController();
    playing.current = abort;
    setError(null);
    setSample("loading");
    try {
      await playSample({ provider, voice: voices.chosen }, abort.signal, () => {
        if (playing.current === abort) setSample("playing");
      });
    } catch (reason) {
      if (!abort.signal.aborted) setError(explain(reason));
    } finally {
      if (playing.current === abort) hush();
    }
  };

  if (voices === null) {
    return (
      <SettingsList label="Voice">
        <SettingsListMessage tone={error === null ? "muted" : "error"}>{error ?? "Loading voices…"}</SettingsListMessage>
      </SettingsList>
    );
  }
  const languages = [...new Set(voices.voices.map(({ language }) => language))];
  const option = ({ id, name }: Voices["voices"][number]) => (
    <option key={id} value={id}>
      {name}
    </option>
  );
  return (
    <SettingsList label="Voice">
      <SettingsListItem
        title={voices.provider}
        description={
          calling ? "Hang up to hear a sample. From the next talk on." : "From the next talk on."
        }
        error={error ?? undefined}
        control={
          <>
            <select
              aria-label={`Voice for ${voices.provider}`}
              className="h-9 max-w-48 rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={voices.chosen}
              onChange={(event) => void choose(event.target.value)}
            >
              {languages.length === 1
                ? voices.voices.map(option)
                : languages.map((language) => (
                    <optgroup key={language ?? ""} label={language ?? "Any language"}>
                      {voices.voices.filter((entry) => entry.language === language).map(option)}
                    </optgroup>
                  ))}
            </select>
            <Button
              variant="outline"
              className="w-28"
              disabled={calling}
              aria-busy={sample === "loading"}
              onClick={() => (sample === null ? void listen() : hush())}
            >
              <Icon
                name={sample === null ? "Play" : sample === "loading" ? "Spinner" : "Square"}
                className={sample === "loading" ? "size-4 animate-spin" : "size-4"}
                aria-hidden
              />
              {sample === null ? "Listen" : "Stop"}
            </Button>
          </>
        }
      />
    </SettingsList>
  );
}

interface Spent {
  seconds: number;
  cost: number;
}
interface Spending {
  today: Spent;
  month: Spent;
  total: Spent;
  providers: Array<Spent & { name: string }>;
}

function Amount({ seconds, cost }: Spent) {
  return (
    <span className="flex items-baseline gap-3 tabular-nums">
      <span className="text-xs text-subtle-foreground">{formatMinutes(seconds)}</span>
      <span className="min-w-14 text-right">{formatCost(cost)}</span>
    </span>
  );
}

export function SpendingSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const [spending, setSpending] = useState<Spending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    rpc.call("spending").then(setSpending, (reason: unknown) => setError(explain(reason)));
  }, [rpc]);
  useEffect(load, [load]);
  useRealtime(SPENDING_CHANNEL, load);

  if (spending === null) {
    return (
      <SettingsList label="Spending">
        <SettingsListMessage tone={error === null ? "muted" : "error"}>{error ?? "Adding up…"}</SettingsListMessage>
      </SettingsList>
    );
  }
  return (
    <SettingsList label="Spending">
      <SettingsListItem title="Today" control={<Amount {...spending.today} />} />
      <SettingsListItem title="This month" control={<Amount {...spending.month} />}>
        {spending.providers.length > 1
          ? spending.providers.map(({ name, ...paid }) => (
              <SettingsListItem key={name} title={name} control={<Amount {...paid} />} />
            ))
          : undefined}
      </SettingsListItem>
      <SettingsListItem title="In total" control={<Amount {...spending.total} />} />
    </SettingsList>
  );
}

export function MemorySettings() {
  const rpc = useRpc<typeof rpcContract>();
  const shortcut = experimental_useCommandShortcut(TOGGLE_COMMAND);
  const [status, setStatus] = useState<string | null>(null);
  const forget = async () => {
    try {
      await rpc.call("forget");
      setStatus("Forgotten.");
    } catch (error) {
      setStatus(explain(error));
    }
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        Press the button with the blue and green sign{shortcut === null ? "" : ` or ${shortcut.label}`} to
        talk, and the small microphone{shortcut === null ? "" : " or the shortcut"} to mute. A new conversation
        picks up the last twelve hours, on any device. The transcript is kept on your bb server.
      </p>
      <div className="flex items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => void forget()}>
          Forget past conversations
        </Button>
        <span role="status" className="text-muted-foreground">
          {status}
        </span>
      </div>
    </div>
  );
}
