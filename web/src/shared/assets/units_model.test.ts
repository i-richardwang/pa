import { describe, expect, test } from "bun:test";
import type { ArtifactView, WorkspaceSource } from "@pa/server/console-protocol";
import {
  catalogNavigation,
  artifactLogicLabel,
  filterSources,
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
    metrics: [{ unit_id: "active_headcount", version: "1.0.0", status: "certified" }],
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
  test("从指标字典与视图库进入探索只传业务目标，不带会话参数", () => {
    const paths: unknown[] = [];
    const navigation = catalogNavigation((...args) => paths.push(args));
    navigation.runUnit({ id: "headcount", version: "1.0.0", space: "certified" });
    navigation.runUnit({ id: "mine", version: "2.0.0", space: "personal" });
    navigation.runView("overview");
    navigation.openArtifact("art_1");
    expect(paths).toEqual([
      [
        "/explore?unit=headcount",
        { kind: "metric", href: "/units?metric=headcount&version=1.0.0" },
      ],
      [
        "/explore?unit=mine",
        { kind: "metric", href: "/units?metric=mine&version=2.0.0&tab=personal" },
      ],
      ["/explore?view=overview"],
      ["/explore?artifact=art_1"],
    ]);
  });
  test("pinSummary 依次列出逻辑、数据与时点三个锁定，多指标视图展示业务指标名称而非合成 ID", () => {
    expect(pinSummary(artifact)).toBe("active_headcount · 最新数据 · 2026-11");
    expect(
      artifactLogicLabel({
        ...artifact,
        drift: {
          artifact_id: artifact.id,
          logic: {
            status: "drifted",
            unit_id: "active_headcount",
            resolved_version: "1.0.0",
            latest_version: "2",
            diffs: [],
          },
          vintage: { status: "current", resolved_vintage: "v2", current_vintage: "v2" },
          clock: { mode: "fixed", resolved: { kind: "latest" } },
        },
      }),
    ).toBe("active_headcount v1.0.0");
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
        logic_digest: "d",
      },
    } as unknown as ArtifactView;
    expect(artifactLogicLabel(multiView)).toBe("跟随 在职人数 等 3 项指标");
    expect(pinSummary(multiView)).toBe("跟随 在职人数 等 3 项指标 · 最新数据 · 2026-11");
  });

  test("isUnitsTab 校验页签", () => {
    expect(isUnitsTab("views")).toBe(false);
    expect(isUnitsTab("sources")).toBe(true);
    expect(isUnitsTab("catalog")).toBe(false);
  });

  test("filterSources 支持按数据源说明检索", () => {
    const sources = [
      {
        id: "staff",
        title: "员工月末快照",
        description: "正式员工月度快照，不含历史已撤销组织。",
        columns: [{ name: "org", title: "组织" }],
      },
      {
        id: "plan",
        title: "部门编制计划",
        columns: [{ name: "hc", title: "编制" }],
      },
    ] as unknown as WorkspaceSource[];
    expect(filterSources(sources, "已撤销").map((s) => s.id)).toEqual(["staff"]);
    expect(filterSources(sources, "编制").map((s) => s.id)).toEqual(["plan"]);
  });
});
