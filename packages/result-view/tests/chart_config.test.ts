import assert from "node:assert/strict";
import { test } from "bun:test";
import { resolveChartStyle, STANDARD_STYLE } from "../src/chart_config.ts";
import { cartesian, series } from "./_model.ts";
import { CHART_CHROME, CHART_SERIES } from "../src/design_tokens.ts";
import { FLOW_CHART_HEIGHT, scrollPane } from "../src/scene.ts";

test("图表高度由容器决定：有界容器被填满，无界容器取流式高度并按界面给定的上限限高", () => {
  assert.equal(FLOW_CHART_HEIGHT, 320);
  assert.equal(scrollPane(true), "min-h-0 flex-1 overflow-auto");
  assert.equal(scrollPane(false), "max-h-(--pa-pane-limit) overflow-auto");
});

test("失焦取色：在焦点内保持本色，落选换成统一失焦色", () => {
  const color = CHART_SERIES[0]!.light;
  const ink = resolveChartStyle(STANDARD_STYLE, false);
  const model = cartesian([series("指标", [1])]);
  assert.equal(ink.color(model, 0), color);
  assert.equal(ink.color(model, 0, false), CHART_CHROME.blurred.light);
});
