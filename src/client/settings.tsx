import { experimental_useCommandShortcut, useRpc } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import type { rpcContract } from "../../server.ts";
import { Button } from "@/components/ui/button";
import { TOGGLE_COMMAND } from "./overlay.tsx";

export function MemorySettings() {
  const rpc = useRpc<typeof rpcContract>();
  const shortcut = experimental_useCommandShortcut(TOGGLE_COMMAND);
  const [status, setStatus] = useState<string | null>(null);
  const forget = async () => {
    try {
      await rpc.call("forget");
      setStatus("Forgotten.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        Press the microphone button{shortcut === null ? "" : ` or ${shortcut.label}`} to talk, and again to
        mute. A new conversation picks up the last twelve hours, on any device. The transcript is kept on
        your bb server.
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
