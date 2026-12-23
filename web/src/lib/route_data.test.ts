import { afterEach, expect, test } from "bun:test";
import { readySoon } from "./route_data";

const saved = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
  if (saved) Object.defineProperty(globalThis, "window", saved);
  else Reflect.deleteProperty(globalThis, "window");
});

const settlesWithin = (work: Promise<unknown>, ms: number): Promise<boolean> =>
  Promise.race([
    work.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ]);

test("浏览器里数据迟迟不到时先打开页面，服务端渲染则等数据齐全", async () => {
  const never = new Promise<never>(() => {});

  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  expect(await settlesWithin(readySoon([never]), 1_500)).toBe(true);

  Reflect.deleteProperty(globalThis, "window");
  expect(await settlesWithin(readySoon([never]), 600)).toBe(false);
  expect(await settlesWithin(readySoon([Promise.resolve()]), 600)).toBe(true);
});
