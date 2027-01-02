import { afterEach, expect, test, vi } from "vitest";
import { formatClock, formatCost, formatMinutes, spendAt } from "../src/client/spend.ts";
import { openSpending } from "../src/server/spending.ts";

afterEach(() => void vi.useRealTimers());

test("adds up days, months and providers", async () => {
  // A Wednesday in the middle of a month, so that its week lies within the month.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 18, 12) });
  const rows = new Map<string, unknown>();
  const kv = {
    get: async (key: string) => structuredClone(rows.get(key)),
    set: async (key: string, value: unknown) => void rows.set(key, structuredClone(value)),
  };
  rows.set("spending", {
    "2025-01-31": { openai: { seconds: 60, cost: 1 } },
    "2026-11-02": { meta: { seconds: 60, cost: 2 } },
  });
  const changed = vi.fn();
  const spending = openSpending(kv as never, changed);
  await Promise.all([
    spending.add("openai", { seconds: 30, cost: 0.25 }),
    spending.add("openai", { seconds: 30, cost: 0.25 }),
    spending.add("xai", { seconds: 10, cost: 3 }),
  ]);
  expect(changed).toHaveBeenCalledTimes(3);
  expect(await spending.summary()).toEqual({
    today: { seconds: 70, cost: 3.5 },
    week: { seconds: 70, cost: 3.5 },
    month: { seconds: 130, cost: 5.5 },
    total: { seconds: 190, cost: 6.5 },
    providers: [
      { id: "xai", seconds: 10, cost: 3 },
      { id: "meta", seconds: 60, cost: 2 },
      { id: "openai", seconds: 60, cost: 0.5 },
    ],
  });
});

test("a week begins on Monday, also across a month", async () => {
  const day = { openai: { seconds: 60, cost: 1 } };
  const ledger = { "2026-11-29": day, "2026-11-30": day, "2026-12-01": day, "2026-12-07": day };
  const spending = openSpending({ get: async () => ledger } as never, vi.fn());
  const weekOf = async (date: number, month = 11) => (await spending.summary(new Date(2026, month, date))).week.cost;
  expect(await weekOf(2)).toBe(2);
  expect(await weekOf(6)).toBe(2);
  expect(await weekOf(7)).toBe(1);
  expect(await weekOf(29, 10)).toBe(1);
});

test("counts on between figures from the server, and writes them short", () => {
  const spend = { cost: 0.1, seconds: 60, perMinute: 0.05, weekBefore: null, at: 1000 };
  const later = spendAt(spend, 121_000);
  expect(later.seconds).toBe(180);
  expect(later.cost).toBeCloseTo(0.2);
  expect(spendAt(spend, 0)).toEqual({ cost: 0.1, seconds: 60 });
  expect([0, 0.004, 0.2, 12].map(formatCost)).toEqual(["$0.00", "under $0.01", "$0.20", "$12.00"]);
  expect([5, 83.9, 3723].map(formatClock)).toEqual(["0:05", "1:23", "1:02:03"]);
  expect([0, 20, 720, 3900].map(formatMinutes)).toEqual(["0 min", "under 1 min", "12 min", "1 h 5 min"]);
});
