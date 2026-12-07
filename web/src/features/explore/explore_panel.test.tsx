import { afterAll, describe, expect, test } from "bun:test";
import { compileView } from "@pa/result-view";
import type { CatalogDto, Presentation, QueryResult } from "@pa/semantic";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { createEmptyDraft } from "./draft";
import { ExplorePanel } from "./ExplorePanel";

const CATALOG: CatalogDto = {
  domains: [{ id: "org", title: "组织人力", description: "组织人力域", time_source: "cal" }],
  measures: [
    {
      id: "headcount",
      title: "在职人数",
      description: "月末在职人数",
      domain: "org",
      format: "integer",
      decimals: 0,
      value_basis: "bucket_end",
      capabilities: { percent_of_total: true },
      drilldown_available: true,
      feasibility: {
        monthly: true,
        year_scoped: false,
        explicit: true,
        calendar: true,
        dimensions: ["org_name"],
        incompatible_dimensions: [],
      },
      formula: "count(distinct emp_id)",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
    {
      id: "attrition_rate",
      title: "主动离职率",
      description: "离职占比",
      domain: "org",
      format: "percent",
      decimals: 1,
      value_basis: "whole_bucket",
      capabilities: {},
      drilldown_available: false,
      feasibility: {
        monthly: true,
        year_scoped: false,
        explicit: true,
        calendar: true,
        dimensions: ["org_name"],
        incompatible_dimensions: [],
      },
      formula: "leavers / headcount",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
  ],
  dimensions: [
    {
      id: "org_name",
      title: "组织归属",
      description: "一级组织",
      type: "string",
      dimension_group: "org",
      numeric_filterable: false,
      dimension_kind: "categorical",
      hierarchies: [],
    },
  ],
  dimension_groups: [{ id: "org", title: "组织", description: "组织架构" }],
  hierarchies: [],
  org_scope: { primary: { dimension: "org_name", title: "组织归属" } },
  org_directory: { organizations: ["示例公司"], departments: [] },
  as_of_month: "2026-11",
  time_context: {},
  business_terms: [],
};

function compareResult(): QueryResult {
  return {
    structure_title: "在职人数、主动离职率 · 按组织归属",
    columns: [
      { key: "bucket_idx", title: "期间", role: "time" },
      { key: "org_name", title: "组织归属", role: "dimension" },
      {
        key: "headcount",
        metric: "headcount",
        title: "在职人数",
        role: "measure",
        format: "integer",
        additive: true,
      },
      {
        key: "attrition_rate",
        metric: "attrition_rate",
        title: "主动离职率",
        role: "measure",
        format: "percent",
        decimals: 1,
        additive: false,
      },
    ],
    rows: [
      { bucket_idx: 0, org_name: "研发中心", headcount: 100, attrition_rate: 0.05 },
      { bucket_idx: 1, org_name: "研发中心", headcount: 112, attrition_rate: 0.04 },
      { bucket_idx: 0, org_name: "运营中心", headcount: 80, attrition_rate: 0.06 },
      { bucket_idx: 1, org_name: "运营中心", headcount: 85, attrition_rate: 0.05 },
    ],
    summary_rows: [],
    metadata: {
      as_of_month: "2026-11",
      time_context: {},
      observation_scopes: [],
      org_scope_summary: { kind: "all" },
      suppressed_count: 0,
      selection_scope: { anchor_bucket: 1 },
      duration_ms: 5,
      snapshot_fingerprint: "snap_style_panel",
      buckets: [
        { from: "2026-10", to: "2026-10", kind: "comparison" },
        { from: "2026-11", to: "2026-11", kind: "primary" },
      ],
      comparison_pairs: [{ primary_bucket: 1, comparison_bucket: 0, label: "较上期" }],
    },
  };
}

function singlePeriodResult(): QueryResult {
  const result = compareResult();
  return {
    ...result,
    metadata: {
      ...result.metadata,
      buckets: result.metadata.buckets.slice(1),
      selection_scope: { anchor_bucket: 0 },
      comparison_pairs: [],
    },
    rows: result.rows
      .filter((row) => row.bucket_idx === 1)
      .map((row) => ({ ...row, bucket_idx: 0 })),
  };
}

const window = new Window();
afterAll(() => window.close());

function renderSettings(presentation: Presentation, result: QueryResult = compareResult()) {
  const draft = createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: CATALOG });
  draft.query.columns.push({ kind: "metric", key: "attrition_rate", metric: "attrition_rate" });
  draft.query.time =
    result.metadata.buckets.length > 1
      ? { kind: "latest_month", compare: "previous_period" }
      : { kind: "latest_month" };
  const panel = window.document.createElement("div");
  panel.innerHTML = renderToStaticMarkup(
    <ExplorePanel
      catalog={CATALOG}
      compiled={compileView(result, presentation, { title: "" })}
      diagnostics={[]}
      draft={{ ...draft, presentation }}
      onChange={() => {}}
    />,
  );
  const button = (name: string) => {
    const match = [...panel.querySelectorAll("button")].find(
      (element) => (element.getAttribute("aria-label") ?? element.textContent) === name,
    );
    if (!match) throw new Error(`Missing button: ${name}`);
    return match;
  };
  const checkbox = (name: string) => {
    const label = [...panel.querySelectorAll("label")].find(
      (element) => element.textContent === name,
    );
    const control = label?.parentElement?.querySelector('[role="checkbox"]');
    if (!control) throw new Error(`Missing checkbox: ${name}`);
    return control;
  };
  return { panel, button, checkbox };
}

function ungroupedResult(): QueryResult {
  const result = singlePeriodResult();
  return {
    ...result,
    structure_title: "在职人数",
    columns: result.columns.filter((col) => col.key !== "org_name" && col.key !== "attrition_rate"),
    rows: [{ bucket_idx: 0, headcount: 185 }],
  };
}

function renderUngrouped(presentation: Presentation) {
  const draft = createEmptyDraft({ metric: "headcount", catalog: CATALOG });
  draft.query.time = { kind: "latest_month" };
  const panel = window.document.createElement("div");
  panel.innerHTML = renderToStaticMarkup(
    <ExplorePanel
      catalog={CATALOG}
      compiled={compileView(ungroupedResult(), presentation, { title: "" })}
      diagnostics={[]}
      draft={{ ...draft, presentation, autoPresentation: false }}
      onChange={() => {}}
    />,
  );
  return panel;
}

describe("ExplorePanel", () => {
  test("single-period comparison selects a horizontal bar and uses one measure", () => {
    const { panel, button } = renderSettings({ type: "bar", x: "org_name", y: ["headcount"] });
    expect(button("柱状图").getAttribute("aria-pressed")).toBe("true");
    expect(button("柱状图").disabled).toBe(false);
    expect(button("折线图").disabled).toBe(true);
    expect(button("饼图").disabled).toBe(true);
    expect(button("横向").getAttribute("aria-pressed")).toBe("true");
    expect(panel.querySelectorAll('[role="radiogroup"] [role="radio"]')).toHaveLength(2);
    expect(panel.querySelector('[aria-label="分类轴"]')).toBeNull();
    expect(panel.textContent).not.toContain("显示总计");
    expect(panel.textContent).not.toContain("每次展示 1 个指标");
  });

  test("a dual-axis bar locks vertical orientation", () => {
    const { button } = renderSettings(
      { type: "bar", y: ["headcount"], y2: ["attrition_rate"] },
      singlePeriodResult(),
    );
    expect(button("横向").disabled).toBe(true);
    expect(button("纵向").disabled).toBe(true);
    expect(button("纵向").getAttribute("aria-pressed")).toBe("true");
  });

  test("an incompatible saved stack can be switched off", () => {
    const { panel, checkbox } = renderSettings(
      { type: "bar", y: ["headcount"], y2: ["attrition_rate"], stack: true },
      singlePeriodResult(),
    );
    const toggle = checkbox("堆叠显示");
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    expect(toggle?.hasAttribute("data-disabled")).toBe(false);
    expect(panel.textContent).toContain("堆叠柱状图不能使用第二数值轴");
  });

  test("the category limit disables vertical orientation with the renderer's reason", () => {
    const result = singlePeriodResult();
    result.rows = Array.from({ length: 121 }, (_, i) => ({
      bucket_idx: 0,
      org_name: `组织${i}`,
      headcount: 1,
      attrition_rate: 0.1,
    }));
    const { button } = renderSettings({ type: "bar", y: ["headcount"] }, result);
    expect(button("纵向").disabled).toBe(true);
    expect(button("纵向").getAttribute("aria-description")).toBe(
      "柱状图分类数（121 项）超过上限（120 项）",
    );
    expect(button("横向").disabled).toBe(false);
  });

  test("an unavailable chart selects the table preview and offers to adopt its settings", () => {
    const { panel, button } = renderSettings({
      type: "line",
      groupBy: "org_name",
      y: ["headcount"],
    });
    expect(button("折线图").disabled).toBe(true);
    expect(button("折线图").getAttribute("aria-pressed")).toBe("false");
    expect(button("表格").getAttribute("aria-pressed")).toBe("true");
    expect(panel.textContent).toContain("原设「折线图」暂不适用于当前结果");
    expect(button("采用表格设置").disabled).toBe(false);
    // 画不出的图型不再提供图表设置，改动它们会把看不见的图型固定下来。
    expect(panel.querySelector('[aria-label="选择显示指标"]')).toBeNull();
    expect(panel.querySelector('[aria-label="数值标签"]')).toBeNull();
    expect(panel.querySelector('[aria-label^="系列样式"]')).toBeNull();
  });

  test("table settings offer totals and a single shading mode control", () => {
    const { panel } = renderSettings({
      type: "table",
      preferences: { table_shading: { palette: "traffic_lights" } },
    });
    expect(panel.textContent).toContain("显示总计");
    expect(panel.textContent).toContain("热力着色");
    expect(panel.textContent).not.toContain("显示单元格数值");
  });

  test("split-series line charts omit the main-only value label mode", () => {
    const base = compareResult();
    const seriesResult: QueryResult = {
      ...base,
      metadata: {
        ...base.metadata,
        buckets: [
          { from: "2026-10", to: "2026-10", kind: "primary" },
          { from: "2026-11", to: "2026-11", kind: "primary" },
        ],
        comparison_pairs: [],
      },
    };
    const { panel } = renderSettings(
      {
        type: "line",
        groupBy: "org_name",
        y: ["headcount"],
        preferences: { value_labels: "all" },
      },
      seriesResult,
    );
    expect(panel.querySelector('[aria-label="数值标签"]')?.textContent).toContain("全部显示");
    expect(panel.textContent).not.toContain("拆分时不可用");
    expect(panel.textContent).not.toContain("每次展示 1 个指标");
  });
});

describe("ExplorePanel sections", () => {
  test("the rail lists breakdown, filter, metrics, compare and options in order", () => {
    const { panel } = renderSettings({ type: "bar", x: "org_name", y: ["headcount"] });
    const titles = [...panel.querySelectorAll('[data-slot="inspector-section"]')].map((section) =>
      section
        .querySelector(
          '[data-slot="inspector-section-trigger"], [data-slot="inspector-section-header"]',
        )
        ?.textContent?.trim(),
    );
    expect(titles).toEqual(["分组", "筛选", "指标", "对比", "选项"]);
    expect(panel.textContent).not.toContain("排序与汇总");
  });

  test("a breakdown shows its dimension with an inline sort and Top N trigger", () => {
    const { panel } = renderSettings({ type: "bar", x: "org_name", y: ["headcount"] });
    expect(panel.querySelector('[aria-label="分组维度：组织归属"]')).not.toBeNull();
    expect(panel.querySelector('[aria-label^="排序与数量"]')).not.toBeNull();
    expect(panel.querySelector('[data-slot="pivot-axes"]')).toBeNull();
  });

  test("a table offers row and column axes with a swap action", () => {
    const { panel, button } = renderSettings({ type: "table" });
    expect(panel.querySelector('[data-slot="pivot-axes"] [aria-label="行"]')).not.toBeNull();
    expect(panel.querySelector('[data-slot="pivot-axes"] [aria-label="列"]')).not.toBeNull();
    expect(button("交换行列")).toBeDefined();
  });

  test("section triggers are named by their section title", () => {
    const { panel } = renderSettings({ type: "bar", x: "org_name", y: ["headcount"] });
    const names = [...panel.querySelectorAll('[data-slot="inspector-section-trigger"]')].map(
      (trigger) => trigger.getAttribute("aria-label"),
    );
    expect(names).toEqual(["分组", "筛选", "指标", "对比"]);
  });

  test("a metric row names its click action", () => {
    const { button } = renderSettings({ type: "table" });
    expect(button("编辑 在职人数").getAttribute("data-slot")).toBe("inspector-row-box");
    expect(button("编辑 主动离职率")).toBeDefined();
  });

  test("an ungrouped table offers no totals and restores a pinned layout", () => {
    const pinned = renderUngrouped({ type: "table", columns: [] });
    expect(pinned.textContent).toContain("恢复自动布局");
    expect(pinned.textContent).not.toContain("显示总计");
    expect(renderUngrouped({ type: "table" }).textContent).not.toContain("恢复自动布局");
  });

  test("charts hide table-only options and tables hide chart-only options", () => {
    const bar = renderSettings({ type: "bar", x: "org_name", y: ["headcount"] });
    expect(bar.panel.querySelector('[aria-label="热力着色"]')).toBeNull();
    const table = renderSettings({ type: "table" });
    expect(table.panel.querySelector('[aria-label="柱图方向"]')).toBeNull();
    expect(table.panel.querySelector('[aria-label="数值标签"]')).toBeNull();
  });
});
