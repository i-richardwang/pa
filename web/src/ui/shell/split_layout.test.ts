import { expect, test } from "bun:test";
import { directoryBounds } from "./split_layout";

test("分栏临界宽度为阅读区和拖动间隔保留空间，宽屏不无限拉伸目录", () => {
  expect(directoryBounds(799.99)).toBeNull();
  expect(directoryBounds(800)).toEqual({ min: 288, initial: 320, max: 338 });
  for (const width of [800, 812.5, 901.75, 902, 1440]) {
    const { initial, max } = directoryBounds(width)!;
    expect(max).toBeGreaterThanOrEqual(initial);
    expect(width - max - 6).toBeGreaterThanOrEqual(456);
  }
  expect(directoryBounds(1440)?.max).toBe(440);
});
