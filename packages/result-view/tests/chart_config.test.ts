import assert from "node:assert/strict";
import { test } from "node:test";
import {
  focusedColor,
  PLOT_FRAME,
  PLOT_PADDING,
  PLOT_RADIUS,
  sceneInsetClass,
} from "../src/chart_config.ts";
import { CHART_CHROME } from "../src/design_tokens.ts";
import { FLOW_CHART_HEIGHT, scrollPane } from "../src/scene.ts";

test("图表高度由容器决定：有界容器被填满，无界容器取流式高度并按视口限高", () => {
  assert.equal(FLOW_CHART_HEIGHT, 320);
  assert.equal(scrollPane(true), "min-h-0 flex-1 overflow-auto");
  assert.match(scrollPane(false), /^max-h-\[min\(70dvh,40rem\)\] overflow-auto$/);
});

test("sceneInsetClass 与 PLOT_PADDING 左边距一致，tile 不画外框", () => {
  assert.equal(sceneInsetClass("card"), "px-4");
  assert.equal(sceneInsetClass("tile"), "px-0");
  assert.equal(PLOT_PADDING.card.left, 16);
  assert.equal(PLOT_PADDING.tile.left, 0);
  assert.equal(PLOT_FRAME.card, true);
  assert.equal(PLOT_FRAME.tile, false);
  assert.equal(PLOT_RADIUS, 10);
});

test("失焦取色：在焦点内保持本色，落选换成统一失焦色", () => {
  assert.equal(focusedColor("#3564cf", true), "#3564cf");
  assert.equal(focusedColor("#3564cf", false), CHART_CHROME.blurred.light);
});
