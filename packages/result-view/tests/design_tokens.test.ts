import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { CHART_DARK_COLORS, SERIES_COLORS } from "../src/chart_config.ts";
import { contrast, parseHex, readableInk } from "../src/compiler/color.ts";
import {
  CHART_CHROME,
  CHART_SERIES,
  FONT_FAMILY,
  type TokenPair,
  UI_TOKENS,
  VALUE_LABEL_CHIP,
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
  assert.deepEqual(cssTokens.get("surface-primary"), { light: "#ffffff", dark: "#161616" });
  assert.deepEqual(cssTokens.get("tertiary"), { ...CHART_CHROME.axisText });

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
  assert.equal(CHART_SERIES.length, 12);
  assert.deepEqual(
    SERIES_COLORS,
    CHART_SERIES.map((pair) => pair.light),
  );
  assert.equal(SERIES_COLORS[0], "#5695f1");
});

test("dark color map covers exactly the pairs that differ", () => {
  assert.equal(CHART_DARK_COLORS[CHART_CHROME.surface.light], CHART_CHROME.surface.dark);
  assert.equal(CHART_DARK_COLORS[CHART_CHROME.gridLine.light], CHART_CHROME.gridLine.dark);
  for (const [light, dark] of Object.entries(CHART_DARK_COLORS)) {
    assert.notEqual(dark, light, `${light} 的暗色值与浅色值相同`);
  }
  for (const pair of CHART_SERIES) {
    assert.equal(CHART_DARK_COLORS[pair.light], undefined);
  }
  // 渲染端查表前会 toLowerCase，键必须为小写。
  for (const key of Object.keys(CHART_DARK_COLORS)) {
    assert.equal(key, key.toLowerCase());
  }
});

test("the variable cut of inter leads the shared font stack", () => {
  assert.equal(FONT_FAMILY.startsWith("'Inter Variable', Inter,"), true);
});

test("value label ink keeps the series hue and stays readable on both label chips", () => {
  for (const theme of ["light", "dark"] as const) {
    const chip = parseHex(VALUE_LABEL_CHIP.fill[theme]);
    assert.ok(chip);
    for (const pair of CHART_SERIES) {
      const ink = parseHex(readableInk(pair[theme], VALUE_LABEL_CHIP.fill[theme]));
      assert.ok(ink);
      assert.ok(contrast(ink, chip) >= 3, `${pair[theme]} 在${theme}底片上对比度不足`);
    }
  }
  // 已经可读的系列色原样保留；浅色系列在白底片上加深而不改成黑字。
  assert.equal(readableInk("#5695f1", VALUE_LABEL_CHIP.fill.light), "#5695f1");
  assert.equal(readableInk("#5695f1", VALUE_LABEL_CHIP.fill.dark), "#5695f1");
  const deepened = readableInk("#f7bfb4", VALUE_LABEL_CHIP.fill.light);
  assert.notEqual(deepened, "#f7bfb4");
  assert.notEqual(deepened, "#000000");
});
