import { describe, expect, test } from "bun:test";
import type { ArtifactView } from "@pa/server/console-protocol";
import {
  artifactHasDrift,
  artifactLogicLabel,
  artifactMetricSummary,
  artifactModeBadge,
  filterArtifacts,
  filterOfficialViews,
  groupByDomain,
  isUnitsTab,
  pinSummary,
} from "./units_model";

const artifact = {
  id: "a1",
  title: "研发在职人数",
  owner: "self",
  visibility: "private",
  archived: false,
  updated_at: "2026-12-01T00:00:00Z",
  logic_pin: {
    mode: "pinned",
    unit_status: "certified",
    unit_id: "active_headcount",
    unit_version: "1.0.0",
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
  test("pinSummary 依次列出逻辑、数据与时点三个锁定，多指标视图展示业务指标名称而非合成 ID", () => {
    expect(pinSummary(artifact)).toBe("active_headcount@1.0.0 · 最新数据 · 2026-11");
    const multiView = {
      ...artifact,
      logic_pin: {
        mode: "follow",
        unit_id: "org_health_snapshot",
        unit_version: "1+1+1",
        unit_status: "certified",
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
    expect(artifactMetricSummary(multiView)).toBe("在职人数 等 3 项指标");
    const rolling = {
      ...artifact,
      clock_pin: { ...artifact.clock_pin, mode: "relative" as const },
    };
    expect(artifactModeBadge(rolling).label).toBe("自定义规则");
    expect(
      artifactModeBadge({ ...rolling, logic_pin: { ...rolling.logic_pin, unit_status: "derived" } })
        .label,
    ).toBe("动态追踪");
    expect(artifactModeBadge(artifact)).toEqual({ label: "自定义规则", tone: "neutral" });
    expect(
      artifactModeBadge({
        ...artifact,
        vintage_pin: { ...artifact.vintage_pin, mode: "pinned" },
      }),
    ).toEqual({ label: "定格快照 · 2026-11", tone: "success" });
    expect(
      artifactModeBadge({
        ...artifact,
        logic_pin: { ...artifact.logic_pin, mode: "follow" },
        vintage_pin: { ...artifact.vintage_pin, mode: "latest" },
        clock_pin: { ...artifact.clock_pin, mode: "relative" },
      }),
    ).toEqual({ label: "动态追踪", tone: "neutral" });
  });

  test("artifactHasDrift 只看逻辑、数据与依赖，不看时点", () => {
    expect(artifactHasDrift(artifact)).toBe(false);
    const drifted = {
      ...artifact,
      drift: {
        ...artifact.drift,
        closure: { status: "drifted", recorded_digest: "a", current_digest: "b" },
      },
    } as ArtifactView;
    expect(artifactHasDrift(drifted)).toBe(true);
    expect(artifactHasDrift({ ...artifact, drift: { status: "unavailable", message: "x" } })).toBe(
      false,
    );
  });

  test("filterArtifacts 排除已归档卡片，isUnitsTab 校验页签，支持官方视图与域分组", () => {
    expect(
      filterArtifacts([artifact, { ...artifact, id: "a2", archived: true }], "研发"),
    ).toHaveLength(1);
    expect(isUnitsTab("views")).toBe(true);
    expect(isUnitsTab("sources")).toBe(true);
    expect(isUnitsTab("catalog")).toBe(false);
    expect(
      groupByDomain([
        { id: "a", domain: "人员规模" },
        { id: "b", domain: "人员流动" },
        { id: "c", domain: "人员规模" },
        { id: "d" },
      ]).map((g) => [g.domain, g.items.length]),
    ).toEqual([
      ["人员规模", 2],
      ["人员流动", 1],
      ["其他", 1],
    ]);
    expect(
      filterOfficialViews(
        [
          {
            id: "ytd_turnover_overview",
            title: "年初至今入离职率总览",
            domain: "人员流动",
            metrics: [{ unit_id: "ytd_total_turnover_rate" }],
          },
        ],
        "流动",
      ),
    ).toHaveLength(1);
  });
});
