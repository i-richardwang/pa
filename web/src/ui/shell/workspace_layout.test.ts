import { expect, test } from "bun:test";
import { assistantBounds, WORKSPACE_GAP } from "./workspace_layout";

test("业务页和助手能同时使用时优先并排，默认给阅读留出空间，拖宽有独立上限", () => {
  expect(assistantBounds(677.99)).toBeNull();
  expect(assistantBounds(678)).toEqual({ min: 320, initial: 320, max: 320 });
  expect(assistantBounds(742)).toEqual({ min: 360, initial: 360, max: 384 });
  expect(assistantBounds(918)).toEqual({ min: 360, initial: 392, max: 560 });
  expect(assistantBounds(1400)).toEqual({ min: 360, initial: 420, max: 600 });
  for (let width = 678; width <= 1200; width++) {
    const { min, initial, max } = assistantBounds(width)!;
    expect(min <= initial && initial <= max).toBe(true);
    expect(width - max - WORKSPACE_GAP).toBeGreaterThanOrEqual(352);
    if (initial > 360) expect(width - initial - WORKSPACE_GAP).toBeGreaterThanOrEqual(520);
  }
});
