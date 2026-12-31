import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "bun:test";
import { CHART_DARK_COLORS } from "../src/chart_config.ts";
import { seriesColorAt } from "../src/compiler/crystal_chart.ts";

import {
  CHART_CHROME,
  CHART_SERIES,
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

test("the series palette feeds serialized options in order", () => {
  assert.equal(new Set(CHART_SERIES.map((pair) => pair.light)).size, CHART_SERIES.length);
  assert.deepEqual(
    CHART_SERIES.map((_, i) => seriesColorAt(i)),
    CHART_SERIES.map((pair) => pair.light),
  );
  assert.equal(seriesColorAt(CHART_SERIES.length), CHART_SERIES[0]!.light);
});

test("dark color map covers exactly the pairs that differ", () => {
  assert.equal(CHART_DARK_COLORS[CHART_CHROME.surface.light], CHART_CHROME.surface.dark);
  assert.equal(CHART_DARK_COLORS[CHART_CHROME.gridLine.light], CHART_CHROME.gridLine.dark);
  for (const [light, dark] of Object.entries(CHART_DARK_COLORS)) {
    assert.notEqual(dark, light, `${light} 的暗色值与浅色值相同`);
  }
  for (const pair of CHART_SERIES) {
    assert.equal(CHART_DARK_COLORS[pair.light], pair.dark);
  }
  // 渲染端查表前会 toLowerCase，键必须为小写。
  for (const key of Object.keys(CHART_DARK_COLORS)) {
    assert.equal(key, key.toLowerCase());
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
      const colors = CHART_SERIES.map((pair) => {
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
          if (j <= i || (j >= 4 && j !== i + 1 && !(i === 0 && j === colors.length - 1))) continue;
          assert.ok(Math.hypot(...a.map((v, k) => v - b[k])) >= 0.08, `${theme}: ${i}, ${j}`);
        }
      }
    }
  }
});
