import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { resultNumber } from "@pa/semantic";
import {
  cellLabel,
  columnDecimals,
  compareCells,
  formatCell,
  formatSeriesValue,
  formatSignedDelta,
  formatTick,
  isBlankCell,
  isRateColumn,
  monthLabel,
  monthRangeLabel,
} from "../src/compiler/format.ts";

describe("百分比格式", () => {
  test("显式 percent 把 0–1 原始比率展示为百分数，默认一位小数", () => {
    assert.equal(formatCell(0.0428, "metric", "percent"), "4.3%");
    assert.equal(formatSeriesValue(0.0428, "percent"), "4.3%");
    assert.equal(formatTick(0.0428, "percent"), "4.3%");
    assert.equal(formatTick(0.04, "percent"), "4%");
  });

  test("列声明的小数位覆盖默认值，调研结果显示为整数百分比", () => {
    assert.equal(formatCell(0.2349, "survey_score", "percent", 0), "23%");
    assert.equal(formatCell(-0.046, "survey_score", "percent", 0), "-5%");
    assert.equal(formatSeriesValue(0.2349, "percent", 0), "23%");
    assert.equal(formatTick(0.225, "percent", 0), "23%");
    assert.equal(formatSignedDelta(0.031, "percentage_point", 0), "+3 pp");
    assert.equal(columnDecimals("survey_score", { survey_score: 0 }), 0);
    assert.equal(columnDecimals("headcount", { survey_score: 0 }), 1);
  });

  test("显式 percentage_point 把 0–1 原始差值展示为百分点", () => {
    assert.equal(formatCell(0.02, "同比变化（百分点）", "percentage_point"), "2.0 pp");
    assert.equal(formatSeriesValue(0.02, "percentage_point"), "2.0 pp");
    assert.equal(formatTick(0.02, "percentage_point"), "2 pp");
    assert.equal(
      isRateColumn("同比变化（百分点）", {
        "同比变化（百分点）": "percentage_point",
      }),
      true,
    );
  });

  test("未声明格式的列按普通数值展示，不按列名推断", () => {
    assert.equal(isRateColumn("ytd_primary_event_rate"), false);
    assert.equal(formatCell(4.28, "exchange_rate"), "4.3");
    assert.equal(formatCell(4.28, "exchange_rate", "number", 2), "4.28");
    assert.equal(formatCell(0.0428, "active_employee_share", "percent"), "4.3%");
  });
});

test("结果呈现模块的空值占位符不手写 ??/|| 破折号", async () => {
  const dirs = ["../src/compiler/", "../src/components/"];
  const files = (
    await Promise.all(
      dirs.map(async (dir) =>
        (
          await readdir(new URL(dir, import.meta.url), { recursive: true })
        )
          .filter((name) => /\.(ts|tsx)$/.test(name) && !name.includes(".test."))
          .map((name) => new URL(`${dir}${name}`, import.meta.url)),
      ),
    )
  ).flat();
  assert.ok(files.length > 5, "没有扫描到任何文件，请检查扫描路径");

  const HAND_ROLLED = /(?:\?\?|\|\|)\s*["']—["']/g;
  assert.notEqual('String(cell ?? "—")'.match(HAND_ROLLED), null, "匹配规则应能识别手写的空值占位");
  assert.equal("cellLabel(cell)".match(HAND_ROLLED), null, "匹配规则不应命中 cellLabel 调用");

  const offenders: string[] = [];
  for (const file of files) {
    if (file.pathname.endsWith("format.ts")) continue;
    if ((await readFile(file, "utf8")).match(HAND_ROLLED)) offenders.push(file.pathname);
  }
  assert.deepEqual(offenders, [], "请改用 cellLabel，空值占位符和分组键要用同一实现");
});

describe("单元格与排序", () => {
  test("数值字符串转成数字，空值显示占位符", () => {
    assert.equal(resultNumber("834"), 834);
    assert.equal(resultNumber(""), null);
    assert.equal(formatCell(null, "active_employee_count"), "—");
    assert.equal(formatCell(12345, "active_employee_count"), "12,345");
  });

  test("维度取值为空、空串或纯空白时显示同一个占位符", () => {
    assert.equal(cellLabel(null), "—");
    assert.equal(cellLabel(""), "—");
    assert.equal(cellLabel("   "), "—");
    assert.equal(cellLabel(0), "0");
    assert.equal(cellLabel("研发"), "研发");
    assert.equal(isBlankCell(0), false);
    assert.equal(isBlankCell("\t"), true);
  });

  test("时间列原样展示不做数字格式化", () => {
    assert.equal(formatCell(2026, "year"), "2026");
    assert.equal(formatCell("2026", "test_people_metrics.year"), "2026");
  });

  test("月份与跨月区间格式化为中文期间标签", () => {
    assert.equal(monthLabel("2026-08"), "2026年8月");
    assert.equal(monthRangeLabel("2026-08", "2026-08"), "2026年8月");
    assert.equal(monthRangeLabel("2026-01", "2026-02"), "2026年1—2月");
    assert.equal(monthRangeLabel("2025-11", "2026-02"), "2025年11月—2026年2月");
  });

  test("排序时数值按大小、字符串按 locale，null 排在最后", () => {
    assert.ok(compareCells("12", "9") > 0);
    assert.ok(compareCells(null, 1) > 0);
    assert.ok(compareCells("阿", null) < 0);
  });
});
