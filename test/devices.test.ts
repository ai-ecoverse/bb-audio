import { expect, test, vi } from "vitest";
import { decisionsFor, listDecisions } from "../src/server/decisions.ts";
import { isIn, type Scope } from "../src/server/devices.ts";
import { deviceSchema } from "../src/shared/devices.ts";

const here = (device: Scope["device"]): Scope => ({ device, elsewhere: false });

test("a thing is for the devices it names, and for all when it names none", () => {
  const items = [{}, { devices: [] }, { devices: ["iphone"] }, { devices: ["ipad", "car"] }, { devices: ["glasses"] }];
  const count = (scope: Scope) => items.filter(isIn(scope)).length;
  expect(count(here(null))).toBe(5);
  expect(count({ device: null, elsewhere: true })).toBe(0);
  expect(items.filter(isIn(here("car")))).toEqual([{}, { devices: [] }, { devices: ["ipad", "car"] }]);
  expect(items.filter(isIn({ device: "car", elsewhere: true }))).toEqual([{ devices: ["iphone"] }, { devices: ["glasses"] }]);
});

test.each([
  ["iphone", ["iphone", "watch", "car"]],
  ["ipad", ["ipad"]],
  ["mac", ["mac"]],
  ["vision", ["vision"]],
  ["watch", ["watch"]],
  ["car", ["car"]],
] as const)("on %s counts what is for %j", (device, counted) => {
  const items = deviceSchema.options.map((name) => ({ devices: [name] }));
  const names = (scope: Scope) => items.filter(isIn(scope)).flatMap(({ devices }) => devices);
  expect(names(here(device)).toSorted()).toEqual([...counted].toSorted());
  expect(names({ device, elsewhere: true })).toEqual(
    deviceSchema.options.filter((name) => !(counted as readonly string[]).includes(name)),
  );
});

test("an item for several devices counts when one of them does", () => {
  expect(isIn(here("iphone"))({ devices: ["watch", "car"] })).toBe(true);
  expect(isIn(here("iphone"))({ devices: ["mac", "car"] })).toBe(true);
  expect(isIn(here("iphone"))({ devices: ["mac", "ipad"] })).toBe(false);
});

test("cards are read by the same rule without a queue", async () => {
  const card = (id: string, ...items: object[]) => ({ threadId: id, title: id, summary: `About ${id}.`, items });
  const loose = (text: string, devices?: string[]) => ({ kind: "loose", text, state: "open", devices });
  const callRpc = vi.fn(async () => ({
    failed: [{ threadId: "thr_f", title: "F", detail: null }],
    questions: [],
    approvals: [],
    cards: [card("thr_a", loose("Update the app", ["iphone"])), card("thr_b", loose("Read it"), loose("Try it", ["mac"]))],
  }));
  const read = async (scope: Scope) =>
    decisionsFor(await listDecisions({ plugins: { callRpc } } as never, scope), null, scope);
  const inCar = await read(here("car"));
  expect(inCar).toContain("2 threads wait for the user on this device");
  expect(inCar).toContain("Read it");
  expect(inCar).not.toMatch(/thr_a|Try it/);
  const others = await read({ device: "car", elsewhere: true });
  expect(others).toContain("2 threads wait for the user on other devices");
  expect(others).toContain("Update the app (only on: iPhone)");
  expect(others).not.toMatch(/Read it|thr_f/);
  expect(await read(here(null))).toContain("3 threads wait for the user:");
});
