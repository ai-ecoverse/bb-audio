import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ProviderId } from "./providers.ts";

export interface Spent {
  seconds: number;
  /** US dollars. */
  cost: number;
}

/** What each provider was paid on one day, by date in the server's time zone. */
type Ledger = Record<string, Partial<Record<ProviderId, Spent>>>;

const KEY = "spending";
const none = (): Spent => ({ seconds: 0, cost: 0 });
const plus = (a: Spent, b: Spent): Spent => ({ seconds: a.seconds + b.seconds, cost: a.cost + b.cost });

export const dayOf = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");

function mondayOf(date: Date): string {
  const daysSince = (date.getDay() + 6) % 7;
  return dayOf(new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysSince));
}

export interface Summary {
  today: Spent;
  /** Since Monday. */
  week: Spent;
  month: Spent;
  total: Spent;
  /** This month by provider, the most expensive first. */
  providers: Array<Spent & { id: ProviderId }>;
}

export interface Spending {
  add(provider: ProviderId, spent: Spent): Promise<void>;
  summary(now?: Date): Promise<Summary>;
}

export function openSpending(kv: BbPluginApi["storage"]["kv"], onChange: () => void): Spending {
  let queue: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<Ledger> => (await kv.get<Ledger>(KEY)) ?? {};
  return {
    add(provider, spent) {
      const work = queue.then(async () => {
        const ledger = await read();
        const day = (ledger[dayOf(new Date())] ??= {});
        day[provider] = plus(day[provider] ?? none(), spent);
        await kv.set(KEY, ledger);
        onChange();
      });
      queue = work.catch(() => undefined);
      return work;
    },
    async summary(now = new Date()) {
      const today = dayOf(now);
      const monday = mondayOf(now);
      const month = today.slice(0, 7);
      const result: Summary = { today: none(), week: none(), month: none(), total: none(), providers: [] };
      const providers = new Map<ProviderId, Spent>();
      for (const [day, paid] of Object.entries(await read())) {
        for (const [id, spent] of Object.entries(paid) as Array<[ProviderId, Spent]>) {
          result.total = plus(result.total, spent);
          if (day === today) result.today = plus(result.today, spent);
          if (day >= monday && day <= today) result.week = plus(result.week, spent);
          if (!day.startsWith(month)) continue;
          result.month = plus(result.month, spent);
          providers.set(id, plus(providers.get(id) ?? none(), spent));
        }
      }
      result.providers = [...providers].map(([id, spent]) => ({ id, ...spent })).sort((a, b) => b.cost - a.cost);
      return result;
    },
  };
}
