import { describe, expect, test } from "bun:test";
import type { ArtifactView } from "@pa/server/console-protocol";
import { changeText } from "#/shared/ChangeList";
import { artifactLogicLabel, isUnitsTab, pinSummary } from "./units_model";

const artifact = {
  id: "a1",
  title: "研发在职人数",
  owner: "self",
  visibility: "private",
  archived: false,
  updated_at: "2026-12-01T00:00:00Z",
  logic_pin: {
    mode: "pinned",
    metrics: [{ unit_id: "active_headcount", version: "1.0.0", status: "certified" }],
    params: {},
    logic_digest: "d",
  },
  vintage_pin: { mode: "latest", publication_version: "v2", effective_watermarks: {} },
  clock_pin: { mode: "fixed", clock_spec: { kind: "latest" }, resolved_points: ["2026-11"] },
  drift: {
    artifact_id: "a1",
    logic: {
      status: "current",
      unit_id: "active_headcount",
      resolved_version: "1.0.0",
      latest_version: "1.0.0",
    },
    vintage: { status: "following", resolved_vintage: "v2", current_vintage: "v2" },
    clock: { mode: "fixed", resolved: { kind: "latest" } },
  },
} as unknown as ArtifactView;

describe("units_model", () => {
  test("changeText 去掉差异行首的符号，正文里的加减号不动", () => {
    expect(changeText("+ 新增限定条件：「工作地点」等于“上海”")).toBe(
      "新增限定条件：「工作地点」等于“上海”",
    );
    expect(changeText("~ 公式：A + B")).toBe("公式：A + B");
    expect(changeText("-5 到 5")).toBe("-5 到 5");
  });

  test("pinSummary 依次列出逻辑、数据与时点三个锁定，多指标视图展示业务指标名称而非合成 ID", () => {
    expect(pinSummary(artifact)).toBe("active_headcount@1.0.0 · 最新数据 · 2026-11");
    const multiView = {
      ...artifact,
      logic_pin: {
        mode: "follow",
        metrics: [
          { unit_id: "active_headcount", version: "1", status: "certified", title: "在职人数" },
          {
            unit_id: "ytd_total_turnover_rate",
            version: "1",
            status: "certified",
            title: "年初至今综合离职率",
          },
          {
            unit_id: "q12_q01_favorability",
            version: "1",
            status: "certified",
            title: "Q01 认同度",
          },
        ],
        params: {},
        logic_digest: "d",
      },
    } as unknown as ArtifactView;
    expect(artifactLogicLabel(multiView)).toBe("跟随 在职人数 等 3 项指标");
    expect(pinSummary(multiView)).toBe("跟随 在职人数 等 3 项指标 · 最新数据 · 2026-11");
  });

  test("isUnitsTab 校验页签", () => {
    expect(isUnitsTab("views")).toBe(true);
    expect(isUnitsTab("sources")).toBe(true);
    expect(isUnitsTab("catalog")).toBe(false);
  });
});
