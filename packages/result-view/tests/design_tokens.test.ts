import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { CHART_DARK_COLORS, SERIES_COLORS } from "../src/chart_config.ts";
import { CHART_CHROME, CHART_SERIES, FONT_FAMILY, UI_TOKENS } from "../src/design_tokens.ts";

const TOKENS_CSS = new URL("../src/tokens.css", import.meta.url);

async function parseCssTokens(): Promise<Map<string, { light: string; dark: string }>> {
  const css = await readFile(TOKENS_CSS, "utf8");
  const tokens = new Map<string, { light: string; dark: string }>();
  for (const match of css.matchAll(/--pa-([a-z0-9-]+):\s*([^;]+);/g)) {
    const [, name, raw] = match;
    const value = raw.replaceAll(/\s+/g, " ").trim();
    const pair = value.match(/^light-dark\((.+),\s*((?:[^()]|\([^)]*\))+)\)$/);
    if (pair) {
      tokens.set(name, { light: pair[1].trim(), dark: pair[2].trim() });
    } else {
      tokens.set(name, { light: value, dark: value });
    }
  }
  return tokens;
}

test("tokens.css and design_tokens.ts define the same values", async () => {
  const cssTokens = await parseCssTokens();
  assert.deepEqual(cssTokens.get("bg"), { light: "#ffffff", dark: "#171717" });
  assert.deepEqual(cssTokens.get("accent"), { light: "#3b6fdb", dark: "#5b8def" });
  assert.deepEqual(cssTokens.get("faint"), { ...CHART_CHROME.axisText });

  for (const [name, pair] of Object.entries(UI_TOKENS)) {
    assert.deepEqual(cssTokens.get(name), { ...pair }, `tokens.css lacks --pa-${name}`);
  }
  // 仅允许非字面色令牌（模糊、阴影、color-mix 派生色）游离于 UI_TOKENS 之外。
  const extra = [...cssTokens.keys()].filter((name) => !(name in UI_TOKENS));
  assert.deepEqual(extra, [
    "selected",
    "glass-blur-card",
    "glass-blur-popup",
    "popover-glow",
    "glass-blur",
  ]);
});

test("the series palette feeds serialized options in order", () => {
  assert.equal(CHART_SERIES.length, 8);
  assert.deepEqual(
    SERIES_COLORS,
    CHART_SERIES.map((pair) => pair.light),
  );
  assert.equal(SERIES_COLORS[0], "#3b6fdb");
});

test("dark color map covers exactly the pairs that differ", () => {
  assert.equal(CHART_DARK_COLORS["#3b6fdb"], "#5b8def");
  assert.equal(CHART_DARK_COLORS[CHART_CHROME.gridLine.light], CHART_CHROME.gridLine.dark);
  for (const [light, dark] of Object.entries(CHART_DARK_COLORS)) {
    assert.notEqual(dark, light, `${light} 的暗色值与浅色值相同`);
  }
  assert.equal(CHART_DARK_COLORS["#123456"], undefined);
  // 渲染端查表前会 toLowerCase，键必须为小写。
  for (const key of Object.keys(CHART_DARK_COLORS)) {
    assert.equal(key, key.toLowerCase());
  }
});

test("the variable cut of inter leads the shared font stack", () => {
  assert.equal(FONT_FAMILY.startsWith("'Inter Variable', Inter,"), true);
});

test("series colors stay readable on the label chip in both themes", () => {
  const luminance = (hex: string): number => {
    const channel = (raw: string) => {
      const v = Number.parseInt(raw, 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return (
      0.2126 * channel(hex.slice(1, 3)) +
      0.7152 * channel(hex.slice(3, 5)) +
      0.0722 * channel(hex.slice(5, 7))
    );
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  assert.ok(contrast("#ffffff", CHART_CHROME.labelChip.light) < 1.45);
  assert.ok(contrast("#000000", CHART_CHROME.labelChip.light) > 1.45);
  for (const pair of CHART_SERIES) {
    assert.ok(
      contrast(pair.light, CHART_CHROME.labelChip.light) >= 1.45,
      `${pair.light} 在浅色背景上对比度不足`,
    );
    assert.ok(
      contrast(pair.dark, CHART_CHROME.labelChip.dark) >= 1.45,
      `${pair.dark} 在深色背景上对比度不足`,
    );
  }
});
