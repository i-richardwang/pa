import { describe, expect, test } from "bun:test";
import { createRequestCoordinator, isAbortError } from "./request_coordinator.ts";

describe("request_coordinator", () => {
  test("新请求使旧响应失效并中止前一个 AbortSignal，关闭后不再发放句柄", () => {
    const coordinator = createRequestCoordinator();
    const first = coordinator.begin();
    expect(first).not.toBeNull();
    if (!first) return;
    expect(first.signal.aborted).toBe(false);
    expect(coordinator.isCurrent(first)).toBe(true);

    const second = coordinator.begin();
    expect(second).not.toBeNull();
    if (!second) return;
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(coordinator.isCurrent(first)).toBe(false);
    expect(coordinator.isCurrent(second)).toBe(true);

    coordinator.invalidate();
    expect(second.signal.aborted).toBe(true);
    expect(coordinator.isCurrent(second)).toBe(false);

    coordinator.close();
    expect(coordinator.begin()).toBeNull();
    expect(coordinator.isClosed()).toBe(true);
  });

  test("乱序返回时仅采纳最新请求结果", async () => {
    const coordinator = createRequestCoordinator();
    const applied: string[] = [];

    let resolveSlow!: (value: string) => void;
    const slowPromise = new Promise<string>((resolve) => {
      resolveSlow = resolve;
    });

    const first = coordinator.begin();
    expect(first).not.toBeNull();
    if (!first) return;
    const firstJob = slowPromise.then((value) => {
      if (coordinator.isCurrent(first)) applied.push(value);
    });

    const second = coordinator.begin();
    expect(second).not.toBeNull();
    if (!second) return;
    const secondJob = Promise.resolve("page-2").then((value) => {
      if (coordinator.isCurrent(second)) applied.push(value);
    });

    await secondJob;
    resolveSlow("page-1");
    await firstJob;

    expect(applied).toEqual(["page-2"]);
  });

  test("isAbortError 正确识别已中止信号与 AbortError", () => {
    const controller = new AbortController();
    expect(isAbortError(new Error("network"), controller.signal)).toBe(false);
    controller.abort();
    expect(isAbortError(new Error("network"), controller.signal)).toBe(true);

    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    expect(isAbortError(abortErr)).toBe(true);
    expect(isAbortError({ name: "AbortError" })).toBe(true);
    expect(isAbortError(new Error("other"))).toBe(false);
  });
});
