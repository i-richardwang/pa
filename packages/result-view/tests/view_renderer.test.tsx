import { expect, test } from "bun:test";
import { PRESENTATION_LIMITS, type ColumnMetadata, type QueryResult } from "@pa/semantic";
import { compileView, type DrilldownTarget } from "../src/compiler/index.ts";
import { ViewPageFooter, ViewRenderer } from "../src/components/ViewRenderer.tsx";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";

const headcountCol: ColumnMetadata = {
  key: "headcount",
  metric: "active_headcount",
  title: "在职人数",
  role: "measure",
  format: "integer",
  additive: true,
  formula_summary: "月末在职人员计数",
  minimum_support: 5,
  drilldown_available: true,
};

const rateCol: ColumnMetadata = {
  key: "attrition_rate",
  metric: "attrition_rate",
  title: "离职率",
  role: "measure",
  format: "percent",
  decimals: 1,
  additive: false,
  drilldown_available: false,
};

function sampleResult(overrides: Partial<QueryResult> = {}): QueryResult {
  return {
    structure_title: "在职人数 · 按部门",
    columns: overrides.columns ?? [
      { key: "bucket_idx", title: "期间", role: "time" },
      { key: "dept", title: "部门", role: "dimension" },
      { key: "dept_name", label_for: "dept", title: "部门名称", role: "dimension" },
      headcountCol,
      rateCol,
    ],
    rows: overrides.rows ?? [
      { bucket_idx: 0, dept: 1, dept_name: "研发部", headcount: 120, attrition_rate: 0.04 },
      { bucket_idx: 0, dept: 2, dept_name: "市场部", headcount: 45, attrition_rate: 0.08 },
    ],
    summary_rows: overrides.summary_rows ?? [],
    comparison_deltas: overrides.comparison_deltas,
    metadata: {
      as_of_month: "2026-05",
      time_context: {},
      observation_scopes: ["在职含试用期"],
      org_scope_summary: { kind: "all" },
      suppressed_count: 1,
      selection_scope: { anchor_bucket: 0 },
      duration_ms: 10,
      snapshot_fingerprint: "snap_rv",
      buckets: [{ from: "2026-05", to: "2026-05", kind: "primary" }],
      ...overrides.metadata,
    },
    ...(overrides.totals ? { totals: overrides.totals } : {}),
  };
}

test("allRows 展开卡片表格的全部明细", () => {
  const result = sampleResult({
    rows: Array.from({ length: 9 }, (_, i) => ({
      bucket_idx: 0,
      dept: i,
      dept_name: `部门 ${i + 1}`,
      headcount: i,
    })),
  });
  expect(renderHtml(<ViewRenderer scene="card" result={result} />)).not.toContain("部门 9");
  expect(renderHtml(<ViewRenderer scene="card" result={result} allRows />)).toContain("部门 9");
});

test("ViewRenderer 使用宿主传入的编译视图", () => {
  const result = sampleResult();
  const compiled = compileView(result, { type: "table" }, { title: "已编译标题" });
  const html = renderHtml(<ViewRenderer scene="card" compiled={compiled} />);
  expect(html).toContain('data-state="ready"');
  expect(html).toContain("已编译标题");
  expect(html).toContain("研发部");
  expect(html).not.toContain("待编译标题");
});

test("交叉表的明细和总计显示中性色的服务端差值", () => {
  const result = sampleResult({
    rows: [
      { bucket_idx: 0, dept: 1, headcount: 100, attrition_rate: 0.04 },
      { bucket_idx: 1, dept: 1, headcount: 150, attrition_rate: 0.01 },
    ],
    summary_rows: [
      { bucket_idx: 1, headcount: 39, attrition_rate: 0.05 },
      { bucket_idx: 0, headcount: 10, attrition_rate: 0.02 },
    ],
    metadata: {
      ...sampleResult().metadata,
      buckets: [
        { from: "2026-04", to: "2026-04", kind: "comparison" },
        { from: "2026-05", to: "2026-05", kind: "primary" },
      ],
      comparison_pairs: [{ primary_bucket: 1, comparison_bucket: 0, label: "较上期" }],
    },
    comparison_deltas: [
      {
        primary_bucket: 1,
        comparison_bucket: 0,
        column: "headcount",
        row: 1,
        summary: false,
        value: 0.125,
        format: "percent",
      },
      {
        primary_bucket: 1,
        comparison_bucket: 0,
        column: "headcount",
        row: 0,
        summary: true,
        value: null,
        format: "percent",
      },
      {
        primary_bucket: 1,
        comparison_bucket: 0,
        column: "attrition_rate",
        row: 1,
        summary: false,
        value: -0.031,
        format: "percentage_point",
      },
      {
        primary_bucket: 1,
        comparison_bucket: 0,
        column: "attrition_rate",
        row: 0,
        summary: true,
        value: 0,
        format: "percentage_point",
      },
    ],
  });
  const presentation = {
    type: "table",
    preferences: { table_shading: { palette: "traffic_lights" } },
  } as const;
  const { container } = render(
    <ViewRenderer
      scene="card"
      result={result}
      presentation={presentation}
      onDrilldown={() => {}}
    />,
  );
  // 带列轴的着色交叉表按热力矩阵渲染，差值列不着色也不可下钻。
  expect(container.querySelector('[data-slot="heat-matrix"]')).not.toBeNull();
  const detail = Array.from(container.querySelectorAll("[data-slot=heat-matrix] td"));
  const changes = detail.filter((cell) => ["+12.5%", "-3.1 pp"].includes(cell.textContent ?? ""));
  expect(changes).toHaveLength(2);
  for (const cell of changes) {
    expect(cell.querySelector("button, [style]")).toBeNull();
    expect(cell.className).not.toMatch(/danger|success/);
  }
  const summary = Array.from(container.querySelectorAll("[data-slot=heat-matrix] tr")).at(
    -1,
  )?.textContent;
  expect(summary).toContain("0.0 pp");
  expect(summary).toContain("—");
  const { block } = compileView(result, presentation);
  expect(block.table.shading?.scales.headcount).toEqual({ min: 100, mid: 125, max: 150 });
  expect(block.table.columns.filter((col) => col.kind === "delta")).toHaveLength(2);
  cleanup();
});

test("四种状态（loading / error / empty / ready）在 card、tile、page 场景下使用统一容器", () => {
  for (const scene of ["card", "tile", "page"] as const) {
    const loadingHtml = renderHtml(<ViewRenderer scene={scene} state="loading" />);
    expect(loadingHtml).toContain('data-slot="view-renderer"');
    expect(loadingHtml).toContain(`data-scene="${scene}"`);
    expect(loadingHtml).toContain('data-state="loading"');
    expect(loadingHtml).toContain('data-slot="loading-mark"');

    const errorHtml = renderHtml(<ViewRenderer scene={scene} error="服务暂不可用" />);
    expect(errorHtml).toContain('data-state="error"');
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain("服务暂不可用");

    const emptyHtml = renderHtml(
      <ViewRenderer scene={scene} result={sampleResult({ rows: [] })} />,
    );
    expect(emptyHtml).toContain('data-state="empty"');
    expect(emptyHtml).toContain("没有找到符合这些条件的数据");

    const readyHtml = renderHtml(
      <ViewRenderer scene={scene} result={sampleResult()} presentation={{ type: "table" }} />,
    );
    expect(readyHtml).toContain('data-state="ready"');
    expect(readyHtml).toContain("研发部");
    expect(readyHtml).toContain("市场部");
  }
});

test("VIEW_SCENES 严格控制标题栏与底部口径区：card 展示完整装饰，tile 与 page 隐藏标题和口径区", () => {
  const result = sampleResult();

  const card = renderHtml(
    <ViewRenderer
      scene="card"
      result={result}
      presentation={{ type: "table" }}
      title="重点部门人数"
    />,
  );
  expect(card).toContain("重点部门人数");
  expect(card).toContain("在职人数 · 按部门");
  expect(card).toContain("数据截至 2026-05");
  expect(card).toContain("数据范围 · 2026-05 · 已保护 1 项");
  expect(card).toContain("公式口径：月末在职人员计数");
  expect(card).toContain("最小样本保护：少于 5 人时不展示");
  expect(card).toContain("口径说明");

  const tile = renderHtml(
    <ViewRenderer
      scene="tile"
      result={result}
      presentation={{ type: "table" }}
      title="重点部门人数"
    />,
  );
  expect(tile).not.toContain("重点部门人数");
  expect(tile).not.toContain("数据截至 2026-05");
  expect(tile).not.toContain("口径说明");

  const page = renderHtml(
    <ViewRenderer
      scene="page"
      result={result}
      presentation={{ type: "table" }}
      title="重点部门人数"
    />,
  );
  expect(page).not.toContain("重点部门人数");
  expect(page).not.toContain("数据截至 2026-05");
  expect(page).not.toContain("口径说明");

  const footer = renderHtml(<ViewPageFooter compiled={compileView(result, { type: "table" })} />);
  expect(footer).toContain("数据范围 · 2026-05 · 已保护 1 项");
  expect(footer).toContain("共 2 行");
});

test("表格下钻仅开放 drilldown_available=true 的非总计单元格并回传精确坐标", () => {
  const clicks: DrilldownTarget[] = [];
  const result = sampleResult({
    summary_rows: [
      { bucket_idx: 0, dept: null, dept_name: null, headcount: 165, attrition_rate: 0.05 },
    ],
  });

  const { getByRole, queryAllByRole } = render(
    <ViewRenderer
      scene="page"
      result={result}
      presentation={{ type: "table" }}
      onDrilldown={(target) => clicks.push(target)}
    />,
  );

  // 仅 headcount 两行数据单元格应渲染下钻按钮，离职率与总计行不渲染。
  const drillButtons = queryAllByRole("button", { name: /^查看明细：/ });
  expect(drillButtons).toHaveLength(2);

  fireEvent.click(getByRole("button", { name: "查看明细：在职人数 120" }));
  expect(clicks).toEqual([
    {
      rowIndex: 0,
      columnKey: "headcount",
      metric: "active_headcount",
      dimensions: { dept: 1 },
      period: { from: "2026-05", to: "2026-05" },
      bucketIdx: 0,
    },
  ]);
  cleanup();
});

test("单系列横向柱状图通过 RankRows 渲染，点击数值触发精确下钻坐标", () => {
  const clicks: DrilldownTarget[] = [];
  const result = sampleResult({
    columns: [
      { key: "bucket_idx", title: "期间", role: "time" },
      { key: "dept", title: "部门", role: "dimension" },
      { key: "dept_name", label_for: "dept", title: "部门名称", role: "dimension" },
      headcountCol,
    ],
  });

  const { container, getByRole } = render(
    <ViewRenderer
      scene="card"
      result={result}
      presentation={{ type: "bar" }}
      onDrilldown={(target) => clicks.push(target)}
    />,
  );

  // 排名表头取分类维度标题；数值按钮供键盘使用，整行点击是同一下钻的鼠标热区。
  expect(container.querySelector("table")?.previousElementSibling?.textContent).toBe("部门");
  fireEvent.click(getByRole("button", { name: /120$/ }));
  fireEvent.click(getByRole("button", { name: /120$/ }).closest("tr") as HTMLElement);
  expect(clicks).toHaveLength(2);
  expect(clicks[1]).toEqual(clicks[0]);
  expect(clicks.slice(0, 1)).toEqual([
    {
      rowIndex: 0,
      columnKey: "headcount",
      metric: "active_headcount",
      dimensions: { dept: 1 },
      period: { from: "2026-05", to: "2026-05" },
      bucketIdx: 0,
    },
  ]);
  cleanup();
});

test("KPI 指标卡支持整段期间下钻，并展示后端 totals 期间与同比", () => {
  const clicks: DrilldownTarget[] = [];
  const kpiResult = sampleResult({
    columns: [{ key: "bucket_idx", title: "期间", role: "time" }, headcountCol],
    metadata: {
      as_of_month: "2026-02",
      time_context: {},
      observation_scopes: ["在职"],
      org_scope_summary: { kind: "all" },
      suppressed_count: 0,
      selection_scope: { anchor_bucket: 1 },
      duration_ms: 5,
      snapshot_fingerprint: "snap_kpi",
      buckets: [
        { from: "2026-01", to: "2026-01", kind: "primary" },
        { from: "2026-02", to: "2026-02", kind: "primary" },
      ],
    },
    rows: [
      { bucket_idx: 0, headcount: 110 },
      { bucket_idx: 1, headcount: 120 },
    ],
    totals: {
      metrics: [
        {
          column: "headcount",
          label: "在职人数",
          value: 120,
          format: "integer",
          period: { from: "2026-01", to: "2026-02", label: "2026年1—2月" },
          comparisons: [{ label: "较上年同期", value: 0.15, format: "percent", decimals: 1 }],
        },
      ],
    },
  });

  const { container, getByRole } = render(
    <ViewRenderer
      scene="card"
      result={kpiResult}
      presentation={{ type: "kpi" }}
      onDrilldown={(target) => clicks.push(target)}
    />,
  );
  expect(container.innerHTML).toContain("2026年1—2月");
  expect(container.innerHTML).toContain("较上年同期 +15.0%");

  fireEvent.click(getByRole("button", { name: "120" }));
  expect(clicks).toEqual([
    {
      rowIndex: -1,
      columnKey: "headcount",
      metric: "active_headcount",
      dimensions: {},
      period: { from: "2026-01", to: "2026-02", label: "2026年1—2月" },
      bucketIdx: 1,
      summary: true,
    },
  ]);
  cleanup();
});

test("明细表超过 240 个指标列时 ViewRenderer 显示错误态", () => {
  const columns = Array.from({ length: PRESENTATION_LIMITS.maxTableLeafColumns + 1 }, (_, i) => ({
    key: `measure_${i}`,
    title: `指标${i}`,
    role: "measure" as const,
  }));
  const html = renderHtml(
    <ViewRenderer
      scene="page"
      result={sampleResult({ columns })}
      presentation={{ type: "table", columns: [] }}
    />,
  );
  expect(html).toContain('data-state="error"');
  expect(html).toContain('role="alert"');
  expect(html).toContain("240");
  expect(html).not.toContain("<table");
});

test("ViewActions 按钮在 card 场景触发 CSV 导出、口径查看与控制台打开", async () => {
  const called: string[] = [];
  const { getByRole } = render(
    <ViewRenderer
      scene="card"
      result={sampleResult()}
      presentation={{ type: "table" }}
      actions={{
        exportCsv: () => {
          called.push("exportCsv");
        },
        inspectDetails: () => {
          called.push("inspectDetails");
        },
        openInExplore: {
          run: () => {
            called.push("openInExplore");
          },
        },
      }}
    />,
  );

  await act(async () => {
    fireEvent.click(getByRole("button", { name: "导出 CSV" }));
    fireEvent.click(getByRole("button", { name: "查看口径" }));
    fireEvent.click(getByRole("button", { name: "在控制台打开" }));
    await Promise.resolve();
  });
  expect(called).toEqual(["exportCsv", "inspectDetails", "openInExplore"]);
  cleanup();
});

test("回退条带显示当前编译原因，各场景也可呈现服务端回退原因", () => {
  const fallbackHtml = renderHtml(
    <ViewRenderer
      scene="page"
      result={sampleResult()}
      presentation={{ type: "line" }}
      fallbackReason="服务端原因"
      fallbackActions={<button type="button">采用表格</button>}
    />,
  );
  expect(fallbackHtml).toContain('data-slot="view-fallback"');
  expect(fallbackHtml).toContain("折线图需要多个连续期间，当前以表格展示。");
  expect(fallbackHtml).toContain("采用表格");

  const empty = renderHtml(
    <ViewRenderer
      scene="card"
      result={{ ...sampleResult(), rows: [] }}
      presentation={{ type: "table" }}
      fallbackReason="结果为空，当前以表格展示。"
    />,
  );
  expect(empty).toContain("结果为空，当前以表格展示。");
  expect(fallbackHtml).not.toContain("服务端原因");
  for (const scene of ["card", "page", "tile"] as const) {
    const html = renderHtml(
      <ViewRenderer
        scene={scene}
        result={sampleResult()}
        presentation={{ type: "table" }}
        fallbackReason="服务端原因"
      />,
    );
    expect(html.match(/data-slot="view-fallback"/g)).toHaveLength(1);
    expect(html).toContain("服务端原因");
  }
});
