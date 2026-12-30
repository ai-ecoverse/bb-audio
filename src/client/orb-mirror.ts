import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { rpcContract } from "../../server.ts";
import type { Cover } from "../server/covers.ts";
import { type OrbSubject, orbSubject } from "./orb/orb-subject.js";

/** The orb pours a new object in, so a thread keeps its own for as long as its cover stays the same. */
const kept = new Map<string, { look: string; subject: Promise<OrbSubject> }>();

async function load(path: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = path;
  await image.decode();
  return image;
}

export function subjectOf(threadId: string, cover: Cover): Promise<OrbSubject> {
  const look = JSON.stringify(cover);
  const before = kept.get(threadId);
  if (before?.look === look) return before.subject;
  const make = async () => {
    const loaded = await Promise.allSettled(cover.pictures.map(load));
    const pictures = loaded.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    // The next talk tries the missing ones again.
    if (pictures.length < loaded.length) kept.delete(threadId);
    return orbSubject(cover.hue, pictures);
  };
  const subject = make();
  kept.set(threadId, { look, subject });
  return subject;
}

/** What the orb mirrors of a thread. Null for the app icon's own colours, as without the Decisions plugin. */
export function useOrbSubject(threadId: string | null): OrbSubject | null {
  const rpc = useRpc<typeof rpcContract>();
  const latest = useRef(rpc);
  latest.current = rpc;
  const [subject, setSubject] = useState<OrbSubject | null>(null);
  useEffect(() => {
    if (threadId === null) {
      setSubject(null);
      return;
    }
    let isCurrent = true;
    const show = (next: OrbSubject | null) => {
      if (isCurrent) setSubject(next);
    };
    void latest.current
      .call("cover", { threadId })
      .then((cover) => (cover === null ? null : subjectOf(threadId, cover)))
      .then(show, () => show(null));
    return () => {
      isCurrent = false;
    };
  }, [threadId]);
  return subject;
}
