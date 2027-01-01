import { test, expect } from "bun:test";
import { CHART_PALETTES, resolveChartStyle, STANDARD_STYLE } from "@pa/result-view";
import { BoardChartStyleSchema } from "@pa/server/console-protocol";
import { sameStyle } from "./chart_style";

test("预设以名称保存，自定义以作者输入的浅色保存，读回后保持各自身份", () => {
  expect(sameStyle(undefined, STANDARD_STYLE)).toBe(true);
  for (const palette of ["classic", "mineral"] as const) {
    const preset = BoardChartStyleSchema.parse({ design: "briefing", palette });
    const custom = BoardChartStyleSchema.parse({
      ...preset,
      palette: CHART_PALETTES[palette].map((p) => p.light.toUpperCase()),
    });
    expect(sameStyle(preset, custom)).toBe(false);
    expect(sameStyle(custom, structuredClone(custom))).toBe(true);
    expect(sameStyle(custom, { ...custom, design: "editorial" })).toBe(false);
    for (const dark of [true, false]) {
      expect(resolveChartStyle(custom, dark).palette).toEqual(
        resolveChartStyle(preset, dark).palette,
      );
    }
  }
});
