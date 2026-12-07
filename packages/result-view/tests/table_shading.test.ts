import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  compileTableShading,
  DIVERGING_PALETTES,
  shadeCell,
  shadingDataScale,
  shadingStops,
} from "../src/compiler/table_shading.ts";
import { CHART_SERIES } from "../src/design_tokens.ts";

const BLUE = CHART_SERIES[0].light;

const columns = [
  { formatKey: "org" },
  { formatKey: "headcount" },
  { formatKey: "rate" },
  { formatKey: "headcount" },
];
const rows: (string | number | null)[][] = [
  ["研发", 100, 0.1, 40],
  ["市场", 20, 0.5, null],
  ["运营", 60, 0.3, 80],
];
const measureKeys = new Set(["headcount", "rate"]);

describe("热力着色刻度", () => {
  test("每个指标键单独计算刻度，同键的多列合并取极值，非指标键没有刻度", () => {
    const shading = compileTableShading({ palette: BLUE }, columns, rows, measureKeys);
    assert.deepEqual(shading.scales, {
      headcount: { min: 20, mid: 60, max: 100 },
      rate: { min: 0.1, mid: 0.3, max: 0.5 },
    });
    assert.equal(shading.values, true);
    assert.equal(shading.flipped, false);
  });

  test("声明的阈值逐项覆盖，未声明中点时取两端的中点", () => {
    const shading = compileTableShading(
      { palette: "red_blue", thresholds: { max: 200 } },
      columns,
      rows,
      measureKeys,
    );
    assert.deepEqual(shading.scales.headcount, { min: 20, mid: 110, max: 200 });
  });

  test("单个阈值落在数据范围外时，自动计算的端点仍包含该阈值", () => {
    const lower = compileTableShading(
      { palette: "red_blue", thresholds: { min: 200 } },
      columns,
      rows,
      measureKeys,
    );
    assert.deepEqual(lower.scales.headcount, { min: 200, mid: 200, max: 200 });

    const middle = compileTableShading(
      { palette: "red_blue", thresholds: { mid: 200 } },
      columns,
      rows,
      measureKeys,
    );
    assert.deepEqual(middle.scales.headcount, { min: 20, mid: 200, max: 200 });
  });

  test("没有任何数值的键没有刻度", () => {
    const shading = compileTableShading(
      { palette: BLUE },
      [{ formatKey: "empty" }],
      [[null], ["—"]],
      new Set(["empty"]),
    );
    assert.deepEqual(shading.scales, {});
  });

  test("默认刻度取各键数据范围的并集，没有数值时为 null", () => {
    assert.deepEqual(shadingDataScale(columns, rows, measureKeys), {
      min: 0.1,
      mid: 50.05,
      max: 100,
    });
    assert.deepEqual(shadingDataScale(columns, rows, new Set(["rate"])), {
      min: 0.1,
      mid: 0.3,
      max: 0.5,
    });
    assert.equal(shadingDataScale(columns, [], measureKeys), null);
  });
});

describe("数值到颜色", () => {
  const mono = compileTableShading({ palette: BLUE }, columns, rows, measureKeys);

  test("单色色阶值越大越浓，不透明度从 0.05 到 0.96，字色按底色对比度切换", () => {
    const low = shadeCell(20, "headcount", mono, false)!;
    const high = shadeCell(100, "headcount", mono, false)!;
    assert.match(low.background, /rgba\(86, 149, 241, 0\.050\)/);
    assert.equal(low.foreground, "primary");
    assert.match(high.background, /rgba\(86, 149, 241, 0\.960\)/);
    assert.equal(high.foreground, "primary");
    assert.equal(shadeCell(20, "headcount", mono, true)!.foreground, "primary");
    assert.equal(shadeCell(100, "headcount", mono, true)!.foreground, "inverse");
  });

  test("单色色阶翻转后最大值最淡", () => {
    const flipped = { ...mono, flipped: true };
    assert.ok(shadeCell(100, "headcount", flipped, false)!.background.includes("0.050"));
  });

  test("单色色阶在暗色主题下沿用同一系列色", () => {
    const dark = shadeCell(100, "headcount", mono, true)!;
    assert.ok(dark.background.includes("86, 149, 241"));
  });

  test("双向色阶的下限、中点、上限对应三段颜色，中间线性插值", () => {
    const diverging = compileTableShading({ palette: "red_blue" }, columns, rows, measureKeys);
    assert.equal(shadeCell(20, "headcount", diverging, false)!.background, "rgb(242, 84, 148)");
    assert.equal(shadeCell(60, "headcount", diverging, false)!.background, "rgb(247, 229, 255)");
    assert.equal(shadeCell(100, "headcount", diverging, false)!.background, "rgb(145, 161, 255)");
    assert.equal(shadeCell(80, "headcount", diverging, false)!.background, "rgb(196, 195, 255)");
  });

  test("双向色阶支持翻转与全部四种内置色板", () => {
    assert.deepEqual(Object.keys(DIVERGING_PALETTES), [
      "traffic_lights",
      "red_blue",
      "viridis",
      "magma",
    ]);
    assert.deepEqual(shadingStops("traffic_lights", false, false), [
      "#f57e86",
      "#f8f5e2",
      "#4dd28f",
    ]);
    assert.deepEqual(shadingStops("traffic_lights", true, false), [
      "#4dd28f",
      "#f8f5e2",
      "#f57e86",
    ]);
    assert.deepEqual(shadingStops(BLUE, false, false), [
      "rgba(86, 149, 241, 0.05)",
      "rgba(86, 149, 241, 0.96)",
    ]);
  });

  test("超出刻度的值按端点着色，非数值和无刻度的键不着色", () => {
    assert.ok(shadeCell(1000, "headcount", mono, false)!.background.includes("0.960"));
    assert.equal(shadeCell("研发", "org", mono, false), undefined);
    assert.equal(shadeCell(3, "org", mono, false), undefined);
    assert.equal(shadeCell(null, "headcount", mono, false), undefined);
  });
});
