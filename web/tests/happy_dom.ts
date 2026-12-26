import { mock } from "bun:test";
import { dirname } from "node:path";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import { Window } from "happy-dom";
import * as React from "react";

const CLASSES =
  "HTMLElement SVGElement Element Node Text Comment DocumentFragment Document HTMLInputElement HTMLTextAreaElement HTMLButtonElement HTMLFormElement Event CustomEvent MouseEvent KeyboardEvent FocusEvent PointerEvent InputEvent MutationObserver ResizeObserver NodeFilter Range";
const FUNCTIONS = "getComputedStyle requestAnimationFrame cancelAnimationFrame";

/**
 * Makes a happy-dom window the global one until the returned function runs. React DOM, base-ui and
 * the testing library read it as they load, so import them only afterwards.
 */
export function installHappyDom(): () => Promise<void> {
  const win = new Window({ url: "http://localhost:8788/" });
  const own = win as unknown as Record<string, unknown>;
  const values = new Map<string, unknown>([
    ["IS_REACT_ACT_ENVIRONMENT", true],
    ["window", win],
    ["self", win],
    ["document", win.document],
    ["navigator", win.navigator],
    ...CLASSES.split(" ").map((key) => [key, own[key]] as const),
    ...FUNCTIONS.split(" ").map((key) => [key, (own[key] as () => void).bind(win)] as const),
  ]);
  const saved = [...values.keys()].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of values)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  // base-ui picks its layout effect once per process, which another test file may have loaded first.
  const baseUi = dirname(Bun.resolveSync("@base-ui/react/package.json", import.meta.dir));
  const runLayoutEffect = React.useLayoutEffect;
  mock.module(Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", baseUi), () => ({
    useIsoLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList) {
      if (typeof document !== "undefined") runLayoutEffect(effect, deps);
    },
  }));
  // FloatingPortal also binds its layout effect at import time, including after SSR tests.
  const cards = dirname(Bun.resolveSync("@pa/result-view", import.meta.dir));
  const floating = Bun.resolveSync("@floating-ui/react/utils", cards);
  const floatingUtils = require(floating);
  mock.module(floating, () => ({ ...floatingUtils, useModernLayoutEffect: runLayoutEffect }));
  // Answers reach the page in microtasks, which `act` drains; on a timer they would land after it.
  notifyManager.setScheduler(queueMicrotask);

  return async () => {
    notifyManager.setScheduler(defaultScheduler);
    await win.happyDOM.close();
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
  };
}
