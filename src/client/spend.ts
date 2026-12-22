import type { VoiceState } from "./voice-client.ts";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const formatCost = (cost: number): string =>
  cost > 0 && cost < 0.01 ? "under $0.01" : dollars.format(cost);

/** 83 seconds as 1:23, and from an hour on 1:02:03. */
export function formatClock(seconds: number): string {
  const whole = Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

/** Whole minutes for a total: "12 min", "1 h 5 min". */
export function formatMinutes(seconds: number): string {
  if (seconds > 0 && seconds < 60) return "under 1 min";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The last figure from the server, carried on at the price of a minute. */
export function spendAt(spend: NonNullable<VoiceState["spend"]>, now: number): { cost: number; seconds: number } {
  const passed = Math.max(0, now - spend.at) / 1000;
  return { cost: spend.cost + (passed / 60) * spend.perMinute, seconds: spend.seconds + passed };
}
