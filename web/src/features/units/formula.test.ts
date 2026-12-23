import { expect, test } from "bun:test";
import type { CaliberFormulaRef } from "@pa/kernel/protocol";
import { formulaParts } from "./formula";

const ref = (unit_id: string, title: string): CaliberFormulaRef => ({
  unit_id,
  version: "1",
  title,
  status: "certified",
  summary: "",
});

test("引用的指标可打开，运算符单独成段", () => {
  expect(
    formulaParts("「离职人数（综合）」 ÷ 「在职人数」（整体）", [
      ref("leavers", "离职人数（综合）"),
      ref("headcount", "在职人数"),
    ]),
  ).toEqual([
    { kind: "metric", text: "离职人数（综合）", id: "leavers" },
    { kind: "operator", text: "÷" },
    { kind: "metric", text: "在职人数", id: "headcount" },
    { kind: "text", text: "（整体）" },
  ]);
});

test("不是指标的引号内容原样保留", () => {
  expect(formulaParts("「去向」 = 仍在原组织 的员工人数", [])).toEqual([
    { kind: "text", text: "「去向」" },
    { kind: "operator", text: "=" },
    { kind: "text", text: "仍在原组织 的员工人数" },
  ]);
  expect(formulaParts("员工人数", [])).toEqual([{ kind: "text", text: "员工人数" }]);
});
