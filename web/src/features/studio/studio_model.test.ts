import { describe, expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  applyAgentEvent,
  assistantTurn,
  defaultPinForm,
  saveArtifactInput,
  suggestAssertion,
  userTurn,
  validateStudioSearch,
} from "./studio_model";

const payload = {
  run_id: "run_1",
  trust_badge: "derived",
  unit_id: "active_headcount",
  unit_version: "1.0.0",
  title: "在职人数",
  clock: { kind: "latest" },
  columns: [
    { key: "period_month", title: "月份", scalar: "string", role: "clock", suppressible: false },
    { key: "org_name", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    { key: "headcount", title: "人数", scalar: "number", role: "measure", suppressible: true },
  ],
  rows: [
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org A" },
      headcount: { value: null, suppressed: true },
    },
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org B" },
      headcount: { value: 42 },
    },
  ],
} as unknown as CrystalBoxPayload;

describe("studio_model", () => {
  test("validateStudioSearch 只保留非空字符串参数", () => {
    expect(validateStudioSearch({ unit: " active_headcount ", artifact: 3, fork: "" })).toEqual({
      unit: "active_headcount",
    });
  });

  test("applyAgentEvent 累积文本、更新工具状态并去重卡片", () => {
    let turns = [userTurn("u1", "在职人数"), assistantTurn("a1")];
    turns = applyAgentEvent(turns, { type: "text_delta", delta: "正在" });
    turns = applyAgentEvent(turns, { type: "text_delta", delta: "分析" });
    turns = applyAgentEvent(turns, {
      type: "tool_status",
      call_id: "c1",
      tool: "analyze",
      title: "运行分析",
      status: "running",
    });
    turns = applyAgentEvent(turns, {
      type: "tool_status",
      call_id: "c1",
      tool: "analyze",
      title: "运行分析",
      status: "succeeded",
    });
    turns = applyAgentEvent(turns, { type: "card", run_id: "run_1", payload });
    turns = applyAgentEvent(turns, { type: "card", run_id: "run_1", payload });
    turns = applyAgentEvent(turns, { type: "error", code: "MODEL_ERROR", message: "模型超时" });
    const last = turns.at(-1);
    expect(last?.text).toBe("正在分析");
    expect(last?.tools).toEqual([{ call_id: "c1", title: "运行分析", status: "succeeded" }]);
    expect(last?.cards.map((c) => c.run_id)).toEqual(["run_1"]);
    expect(last?.error).toBe("模型超时");
    expect(turns[0]?.text).toBe("在职人数");
  });

  test("saveArtifactInput 仅在相对时点模式下携带 relative_clock", () => {
    const form = defaultPinForm(payload);
    expect(saveArtifactInput("run_1", form)).toEqual({
      run_id: "run_1",
      title: "在职人数",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    expect(
      saveArtifactInput("run_1", {
        ...form,
        clock_mode: "relative",
        relative: { kind: "trailing", count: 12, unit: "month" },
      }).relative_clock,
    ).toEqual({ kind: "trailing", count: 12, unit: "month" });
  });

  test("suggestAssertion 跳过被抑制单元格并以时点与维度定位行", () => {
    expect(suggestAssertion(payload)).toEqual({
      id: "headcount_baseline",
      description: "人数与认证时的取值一致",
      column: "headcount",
      row_where: { period_month: "2026-11", org_name: "Org B" },
      expect: 42,
    });
  });
});
