import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** What the Decisions plugin knows of each thread's look, as far as it is used here. */
const coversSchema = z.object({
  picturePath: z.string(),
  covers: z.array(
    z.object({
      threadId: z.string(),
      hue: z.number(),
      pictures: z.array(z.object({ hash: z.string(), from: z.string() })),
    }),
  ),
});

export const coverSchema = z.object({
  /** In OKLCH, from 0 to 359. */
  hue: z.number(),
  /** Where the page finds the best pictures, on bb's own address. */
  pictures: z.array(z.string()),
});
export type Cover = z.output<typeof coverSchema>;

/** Every thread of a project would show these. */
const OF_THE_PROJECT = new Set(["readme", "repo"]);
/** As many as the orb has room for. */
const SHOWN = 3;

/** A thread's colour and its own best pictures, or null without the Decisions plugin. */
export async function coverOf(sdk: BbPluginApi["sdk"], threadId: string): Promise<Cover | null> {
  const found = await sdk.plugins
    .callRpc({
      pluginId: "decisions",
      method: "listCovers",
      input: { threadIds: [threadId] },
      outputSchema: coversSchema,
    })
    .catch(() => undefined);
  const cover = found?.covers.find((entry) => entry.threadId === threadId);
  if (found === undefined || cover === undefined) return null;
  const own = cover.pictures.filter(({ from }) => !OF_THE_PROJECT.has(from));
  return { hue: cover.hue, pictures: own.slice(0, SHOWN).map(({ hash }) => found.picturePath + hash) };
}
