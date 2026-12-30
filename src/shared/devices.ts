import { z } from "zod";

/** The kinds of device the Decisions plugin knows, by its names. */
export const deviceSchema = z.enum(["iphone", "ipad", "mac", "vision", "watch", "car"]);
export type Device = z.output<typeof deviceSchema>;
