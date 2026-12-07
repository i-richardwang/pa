import { compileView } from "@pa/result-view";
import { describe, expect, test } from "bun:test";
import type { QueryResult } from "@pa/semantic";
import { renderToStaticMarkup } from "react-dom/server";
import type { ResultCardPayload } from "../result_delivery.ts";
import { ResultCard } from "./result_card.tsx";

const tableResult: QueryResult = {
  structure_title: "在职人数 · 按部门",
  columns: [
    { key: "bucket_idx", title: "期间", role: "time" },
    { key: "dept", title: "部门", role: "dimension" },
    {
      key: "headcount",
      metric: "active_headcount",
      title: "在职人数",
      role: "measure",
      format: "integer",
      additive: true,
      drilldown_available: true,
    },
  ],
  rows: [
    { bucket_idx: 0, dept: "研发", headcount: 120 },
    { bucket_idx: 0, dept: "市场", headcount: 45 },
  ],
  summary_rows: [],
  metadata: {
    as_of_month: "2026-07",
    time_context: {},
    observation_scopes: ["在职含试用期"],
    org_scope_summary: { kind: "all" },
    suppressed_count: 0,
    selection_scope: { anchor_bucket: 0 },
    duration_ms: 8,
    snapshot_fingerprint: "snap_1",
    buckets: [{ from: "2026-07", to: "2026-07", kind: "primary" }],
  },
};

const kpiResult: QueryResult = {
  structure_title: "在职人数",
  totals: {
    metrics: [
      {
        column: "headcount",
        label: "在职人数",
        value: 165,
        format: "integer",
        comparisons: [],
      },
    ],
  },
  columns: [
    { key: "bucket_idx", title: "期间", role: "time" },
    {
      key: "headcount",
      metric: "active_headcount",
      title: "在职人数",
      role: "measure",
      format: "integer",
      additive: true,
      drilldown_available: true,
    },
  ],
  rows: [{ bucket_idx: 0, headcount: 165 }],
  summary_rows: [],
  metadata: tableResult.metadata,
};

const sampleRun: ResultCardPayload = {
  run_id: "run_1",
  explore_url: "https://pa.example.com/explore?from_run=run_1",
  result: tableResult,
  presentation: { type: "table" },
  structure_title: "在职人数 · 按部门",
};

type ResultCardProps = React.ComponentProps<typeof ResultCard>;

function renderCard(overrides: Partial<ResultCardProps> = {}): string {
  return renderToStaticMarkup(
    <ResultCard
      compiled={compileView(tableResult, sampleRun.presentation, {
        title: sampleRun.structure_title,
      })}
      status=""
      error={null}
      waiting={false}
      fullscreen={false}
      canFullscreen={false}
      canExport={false}
      {...overrides}
    />,
  );
}

describe("ResultCard", () => {
  test("loading / error / empty 三种未就绪状态均落在边框卡片内", () => {
    const loadingHtml = renderCard({ compiled: null, waiting: true, status: "正在加载分析结果…" });
    expect(loadingHtml).toContain('data-state="loading"');
    expect(loadingHtml).toContain("正在加载分析结果…");
    expect(loadingHtml).toContain("border-trans-10");

    const errorHtml = renderCard({ compiled: null, waiting: false, error: "Run unavailable" });
    expect(errorHtml).toContain('data-state="error"');
    expect(errorHtml).toContain("Run unavailable");

    const emptyHtml = renderCard({
      compiled: null,
      waiting: false,
      error: null,
      status: "查询已取消。",
    });
    expect(emptyHtml).toContain('data-state="empty"');
    expect(emptyHtml).toContain("查询已取消。");
  });

  test("表格卡片渲染 ViewRenderer、导出、控制台链接与全屏切换", () => {
    const html = renderCard({
      canExport: true,
      canFullscreen: true,
      exploreHref: sampleRun.explore_url,
      onExport: () => Promise.resolve(),
      onOpenExplore: () => Promise.resolve(),
      onFullscreen: () => Promise.resolve(),
    });
    expect(html).toContain('data-scene="card"');
    expect(html).toContain('data-state="ready"');
    expect(html).toContain("在职人数 · 按部门");
    expect(html).toContain("导出 CSV");
    expect(html).toContain("在控制台打开");
    expect(html).toContain("全屏");
    expect(html).toContain("数据范围 · 2026-07");
  });

  test("renders the prepared result and title", () => {
    const compiled = compileView(
      tableResult,
      { type: "table", columns: [] },
      { title: "Prepared view" },
    );
    const html = renderCard({ compiled });
    expect(html).toContain('data-state="ready"');
    expect(html).toContain("Prepared view");
    expect(html).toContain("研发");
  });

  test("长表内嵌时只有一个全屏入口，全屏后展示全部行", () => {
    const run = {
      ...sampleRun,
      result: {
        ...tableResult,
        rows: Array.from({ length: 9 }, (_, i) => ({
          bucket_idx: 0,
          dept: `单元 ${i + 1}`,
          headcount: i,
        })),
      },
    };
    const props = {
      compiled: compileView(run.result, run.presentation),
      canFullscreen: true,
      onFullscreen: async () => {},
      onExitFullscreen: async () => {},
    };
    const inline = renderCard(props);
    expect(inline).not.toContain("单元 9");
    expect(inline.match(/>\s*全屏(?:查看全部)?<\/button>/g)).toHaveLength(1);
    expect(inline).toContain("全屏查看全部");

    const full = renderCard({ ...props, fullscreen: true });
    expect(full).toContain("单元 9");
    expect(full).toContain("退出全屏");
    expect(full).not.toContain("全屏查看全部");
  });

  test("KPI 卡片同样提供导出与控制台入口，并支持展示服务端图型回退说明", () => {
    const html = renderCard({
      compiled: compileView(kpiResult, { type: "kpi" }, { title: "在职人数" }),
      fallbackReason: "单值指标已使用指标卡展示。",
      canExport: true,
      fullscreen: true,
      exploreHref: sampleRun.explore_url,
      onExport: () => Promise.resolve(),
      onExitFullscreen: () => Promise.resolve(),
    });
    expect(html).toContain("165");
    expect(html).toContain("导出 CSV");
    expect(html).toContain("在控制台打开");
    expect(html).toContain("退出全屏");
    expect(html.match(/data-slot="view-fallback"/g)).toHaveLength(1);
    expect(html).toContain("单值指标已使用指标卡展示。");
  });
});
