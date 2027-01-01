import { customInk, similarSwatch } from "../src/compiler/color.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "bun:test";
import { resolveChartStyle, STANDARD_STYLE } from "../src/chart_config.ts";

import {
  CHART_CHROME,
  CHART_SERIES,
  MINERAL_SERIES,
  FONT_FAMILY,
  type TokenPair,
  UI_TOKENS,
} from "../src/design_tokens.ts";

const TOKENS_CSS = new URL("../src/tokens.css", import.meta.url);
const SCALE_STEP = /^(?:gray|blue|ruby|jade|yellow)-\d+$/;

function splitLightDark(value: string): TokenPair {
  const match = value.match(/^light-dark\((.*)\)$/);
  if (!match) return { light: value, dark: value };
  let depth = 0;
  for (let i = 0; i < match[1].length; i++) {
    const ch = match[1][i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      return { light: match[1].slice(0, i).trim(), dark: match[1].slice(i + 1).trim() };
    }
  }
  throw new Error(`malformed light-dark(): ${value}`);
}

async function parseCssTokens(): Promise<Map<string, TokenPair>> {
  const css = await readFile(TOKENS_CSS, "utf8");
  const root = css.slice(css.indexOf(":root {"), css.indexOf("@theme inline"));
  const raw = new Map<string, string>();
  for (const match of root.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) {
    raw.set(match[1], match[2].replaceAll(/\s+/g, " ").trim());
  }
  const resolve = (value: string, theme: keyof TokenPair): string => {
    const pair = splitLightDark(value);
    return pair[theme].replace(/^var\(--([a-z0-9-]+)\)$/, (_, name: string) => {
      const target = raw.get(name);
      assert.ok(target, `tokens.css lacks --${name}`);
      return resolve(target, theme);
    });
  };
  const tokens = new Map<string, TokenPair>();
  for (const [name, value] of raw) {
    if (SCALE_STEP.test(name)) continue;
    tokens.set(name, { light: resolve(value, "light"), dark: resolve(value, "dark") });
  }
  return tokens;
}

test("tokens.css and design_tokens.ts define the same values", async () => {
  const cssTokens = await parseCssTokens();
  assert.deepEqual(cssTokens.get("surface-primary"), { light: "#fafafa", dark: "#222222" });
  assert.deepEqual(cssTokens.get("secondary"), { ...CHART_CHROME.axisText });

  for (const [name, pair] of Object.entries(UI_TOKENS)) {
    assert.deepEqual(cssTokens.get(name), { ...pair }, `tokens.css lacks --${name}`);
  }
  // 仅允许复合阴影游离于 UI_TOKENS 之外。
  const extra = [...cssTokens.keys()].filter((name) => !(name in UI_TOKENS));
  assert.deepEqual(extra, [
    "shadow-control",
    "shadow-app-section",
    "shadow-checkbox",
    "shadow-focus-glow",
    "shadow-popover-glow",
  ]);
});

test("系列顺序和图表语义在明暗模式下不变", () => {
  for (const mode of ["light", "dark"] as const) {
    const ink = resolveChartStyle(STANDARD_STYLE, mode === "dark");
    for (const [i, c] of CHART_SERIES.entries()) assert.equal(ink.series(i), c[mode]);
    assert.equal(ink.series(CHART_SERIES.length), CHART_SERIES[0]![mode]);
    for (const role of Object.values(CHART_CHROME)) assert.equal(ink.tone(role), role[mode]);
  }
});

test("the chart canvas uses the same font order as Cromma", async () => {
  const css = await readFile(
    new URL("../../../web/src/ui/primitives/magpie/styles/cromma/tokens.css", import.meta.url),
    "utf8",
  );
  const stack = css.match(/--font-sans:\s*([^;]+);/)?.[1];
  assert.equal(stack?.replaceAll(/\s+/g, " ").replaceAll('"', "'"), FONT_FAMILY);
  assert.equal(FONT_FAMILY.startsWith("'Google Sans Flex Variable',"), true);
});

function linearRgb(hex: string) {
  return hex
    .slice(1)
    .match(/../g)!
    .map((v) => parseInt(v, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
}

function luminance(hex: string) {
  const rgb = linearRgb(hex);
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
test("all series and semantic marks have WCAG contrast of at least 3:1", () => {
  for (const theme of ["light", "dark"] as const) {
    const surface = luminance(CHART_CHROME.surface[theme]);
    for (const pair of [
      ...CHART_SERIES,
      ...MINERAL_SERIES,
      ...Object.entries(UI_TOKENS)
        .filter(([key]) => key.startsWith("chart-"))
        .map(([, v]) => v),
    ]) {
      const ink = luminance(pair[theme]);
      assert.ok(
        (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05) >= 3,
        pair[theme],
      );
    }
  }
});

test("方向色是一对不同色相，两个主题下都不借用绿与红", () => {
  const hue = (hex: string) => {
    const [r, g, b] = hex
      .slice(1)
      .match(/../g)!
      .map((v) => Number.parseInt(v, 16)) as [number, number, number];
    const max = Math.max(r, g, b);
    const span = max - Math.min(r, g, b);
    const turn =
      max === r ? ((g - b) / span + 6) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4;
    return turn * 60;
  };
  for (const theme of ["light", "dark"] as const) {
    const up = hue(UI_TOKENS["chart-positive"][theme]);
    const down = hue(UI_TOKENS["chart-negative"][theme]);
    assert.ok(up > 200 && up < 240, `${up}`);
    assert.ok(down > 15 && down < 45, `${down}`);
  }
});

test("红绿色觉模拟下，前四个系列两两有别，扩展序列相邻色有别", () => {
  // Machado 2009 的红色盲、绿色盲矩阵作用于线性 RGB。距离下限仅用于防止色板回归。
  for (const matrix of [
    [
      [0.152, 1.053, -0.205],
      [0.115, 0.786, 0.099],
      [-0.004, -0.048, 1.052],
    ],
    [
      [0.367, 0.861, -0.228],
      [0.28, 0.673, 0.047],
      [-0.012, 0.043, 0.969],
    ],
  ]) {
    for (const theme of ["light", "dark"] as const) {
      for (const palette of [CHART_SERIES, MINERAL_SERIES]) {
        const colors = palette.map((pair) => {
          const rgb = linearRgb(pair[theme]);
          return matrix.map((row) =>
            Math.max(
              0,
              Math.min(
                1,
                row.reduce((v, k, i) => v + k * rgb[i], 0),
              ),
            ),
          );
        });
        for (const [i, a] of colors.entries()) {
          for (const [j, b] of colors.entries()) {
            if (j <= i || (j >= 4 && j !== i + 1 && !(i === 0 && j === colors.length - 1)))
              continue;
            assert.ok(Math.hypot(...a.map((v, k) => v - b[k])) >= 0.08, `${theme}: ${i}, ${j}`);
          }
        }
      }
    }
  }
});

test("恢复预设色不改变深色版本，自定义色在深色画布保留对比和明度层次", () => {
  for (const pair of [...CHART_SERIES, ...MINERAL_SERIES])
    assert.deepEqual(customInk(pair.light.toUpperCase()), pair);
  for (const [a, b] of [
    ["#006000", "#008000"],
    ["#006060", "#008080"],
    ["#606000", "#808000"],
    ["#000000", "#111111"],
  ] as const) {
    const first = customInk(a)!.dark,
      second = customInk(b)!.dark;
    assert.ok(luminance(first) < luminance(second));
    for (const color of [first, second]) {
      const contrast = (luminance(color) + 0.05) / (luminance(CHART_CHROME.surface.dark) + 0.05);
      assert.ok(contrast > 6 && contrast < 9);
      assert.ok(!color.slice(1).match(/../g)!.includes("ff"));
    }
  }
  assert.equal(customInk("var(--red)"), null);
  for (const hex of ["#000000", "#315f55", "#ff0000", "#0044FF", "#777777"]) {
    const pair = customInk(hex)!;
    assert.equal(pair.light, hex.toLowerCase());
    assert.ok((luminance(pair.dark) + 0.05) / (luminance(CHART_CHROME.surface.dark) + 0.05) > 6);
  }
  assert.notEqual(customInk("#222222")!.dark, customInk("#777777")!.dark);
});

test("简报小字和刊物反白标签在两种底色下至少达到 4.5:1 对比度", () => {
  for (const pair of [
    ...CHART_SERIES,
    ...MINERAL_SERIES,
    customInk("#ff0000")!,
    customInk("#008c45")!,
  ]) {
    for (const dark of [false, true]) {
      const { accent } = resolveChartStyle({ design: "briefing", palette: [pair.light] }, dark);
      const a = luminance(accent),
        b = luminance(CHART_CHROME.surface[dark ? "dark" : "light"]);
      assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, accent);
    }
  }
});

test("自定义夜间配色整组分配，保留预设色、原始输入和示例的一致性", () => {
  const palette = CHART_SERIES.map((p) => p.light);
  palette[0] = "#2b00c9";
  assert.equal(customInk(palette[0])!.dark, CHART_SERIES[6]!.dark);
  const style = { ...STANDARD_STYLE, palette };
  const night = resolveChartStyle(style, true);
  const day = resolveChartStyle(style, false);
  assert.deepEqual(
    palette.map((_, i) => day.series(i)),
    palette,
  );
  assert.deepEqual(night.palette.slice(1), CHART_SERIES.slice(1));
  const rgb = (hex: string) =>
    hex
      .slice(1)
      .match(/../g)!
      .map((x) => Number.parseInt(x, 16));
  const gap = rgb(night.series(0)).map((v, i) => v - rgb(night.series(6))[i]!);
  assert.ok(Math.hypot(...gap) >= 45);
  for (const [i, color] of palette.entries()) {
    assert.equal(night.sample(i).series(0), night.series(i));
    assert.equal(night.palette[i]!.light, color);
  }
  assert.equal(similarSwatch(palette, 0), -1);
  assert.equal(similarSwatch(palette.with(0, "#7458b1"), 0), 6);
});

test("密集色阶保持深色对比和各系列独立，分配不依赖输入顺序", () => {
  for (const palette of [
    ["#006000", "#008000", ...MINERAL_SERIES.slice(2).map((p) => p.light)],
    ["#4b43c5", "#2f49e7", "#5d5dd6", "#4839f3", "#b77880", "#2614f4", "#da0f1d", "#697d43"],
    Array.from({ length: 8 }, (_, i) => `#2${i}43ab`),
    Array.from({ length: 8 }, (_, i) => `#00000${i}`),
  ]) {
    const ink = resolveChartStyle({ ...STANDARD_STYLE, palette }, true);
    const colors = ink.palette.map((p) => p.dark);
    assert.equal(new Set(colors).size, 8);
    for (const dark of colors)
      assert.ok((luminance(dark) + 0.05) / (luminance(CHART_CHROME.surface.dark) + 0.05) >= 4.5);
    const reversed = resolveChartStyle({ ...STANDARD_STYLE, palette: palette.toReversed() }, true);
    assert.deepEqual(ink.palette, reversed.palette.toReversed());
    if (palette[0] === "#006000") assert.ok(luminance(ink.series(0)) < luminance(ink.series(1)));
  }
});
