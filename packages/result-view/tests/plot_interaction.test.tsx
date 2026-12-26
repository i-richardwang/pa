import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render } from "./_dom.ts";
import type { CrystalBoxPayload, OutputColumn, ViewPresentation } from "@pa/kernel/protocol";
import {
  BarChart3,
  ChartBarDecreasing,
  ChartLine,
  ChartNoAxesCombined,
  Grid3X3,
  Hash,
  Table2,
} from "lucide-react";
import type { CardHost, SaveSource } from "../src/card_host.ts";
import { defaultPresentationOf, planSavePresentation } from "../src/compiler/stage_presentation.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import { READOUT_LOCATE_ACTION, ReadoutCard } from "../src/components/ReadoutCard.tsx";
import { viewOption } from "../src/components/ViewSwitch.tsx";
import {
  base,
  button,
  click,
  headcountPair,
  labelled,
  measureOf,
  openMenu,
  openPlotEditor,
  pointCard,
  presentation,
  pressEscape,
  type,
  wide,
} from "./_card.ts";

afterEach(cleanup);

const stage = (container: ParentNode) =>
  container.querySelector("[data-stage]")?.getAttribute("data-stage");

const planned = (source: SaveSource) => defaultPresentationOf(planSavePresentation(source));

const clockCol: OutputColumn = {
  key: "__clock_label",
  title: "观察时点",
  scalar: "string",
  role: "clock",
  suppressible: false,
};

const wideSixMeasures: CrystalBoxPayload = {
  ...base,
  title: "组织人力月度概览",
  clock: { kind: "range", from: "2026-09", to: "2026-11", grain: "month" },
  meta: { ...base.meta, clock_points: ["2026-09", "2026-10", "2026-11"], suppressed_cell_count: 0 },
  run_facts: { ...base.run_facts, clock_points: ["2026-09", "2026-10", "2026-11"], gates: [] },
  columns: [
    clockCol,
    {
      key: "hires",
      title: "入职人数",
      scalar: "number",
      role: "measure",
      quantity: "flow",
      suppressible: true,
    },
    {
      key: "leavers",
      title: "离职人数",
      scalar: "number",
      role: "measure",
      quantity: "flow",
      suppressible: true,
    },
    {
      key: "headcount",
      title: "在职人数",
      scalar: "number",
      role: "measure",
      quantity: "stock",
      suppressible: true,
    },
    {
      key: "leave_rate",
      title: "离职率",
      scalar: "number",
      role: "measure",
      quantity: "rate",
      suppressible: true,
    },
    {
      key: "avg_tenure",
      title: "平均司龄",
      scalar: "number",
      role: "measure",
      quantity: "duration",
      value_unit: { symbol: "年" },
      suppressible: true,
    },
    {
      key: "avg_salary",
      title: "人均月薪",
      scalar: "number",
      role: "measure",
      quantity: "stock",
      value_unit: { symbol: "元" },
      suppressible: true,
    },
  ],
  rows: [
    {
      __clock_label: { value: "2026-09" },
      hires: { value: 45 },
      leavers: { value: 20 },
      headcount: { value: 1200 },
      leave_rate: { value: 0.017 },
      avg_tenure: { value: 3.1 },
      avg_salary: { value: 25000 },
    },
    {
      __clock_label: { value: "2026-10" },
      hires: { value: 52 },
      leavers: { value: 18 },
      headcount: { value: 1234 },
      leave_rate: { value: 0.015 },
      avg_tenure: { value: 3.2 },
      avg_salary: { value: 25400 },
    },
    {
      __clock_label: { value: "2026-11" },
      hires: { value: 60 },
      leavers: { value: 25 },
      headcount: { value: 1269 },
      leave_rate: { value: 0.02 },
      avg_tenure: { value: 3.2 },
      avg_salary: { value: 25800 },
    },
  ],
};

const monthlyHiresFlow: CrystalBoxPayload = {
  ...wideSixMeasures,
  title: "入职人数",
  columns: [clockCol, wideSixMeasures.columns[1]!],
  rows: wideSixMeasures.rows.map(({ __clock_label, hires }) => ({
    __clock_label: __clock_label!,
    hires: hires!,
  })),
};

const singleMeasureCategory: CrystalBoxPayload = {
  ...pointCard,
  title: "在职人数（按组织）",
  columns: [pointCard.columns[0]!, pointCard.columns[1]!],
  rows: pointCard.rows.map(({ org_name, headcount }) => ({
    org_name: org_name!,
    headcount: headcount!,
  })),
};

test("viewOption 根据统一 ChartForm 返回对应图标与标签", () => {
  expect(viewOption("kpi")).toEqual({ label: "指标卡", icon: Hash });
  expect(viewOption("table")).toEqual({ label: "表格", icon: Table2 });
  expect(viewOption("chart")).toEqual({ label: "图表", icon: BarChart3 });
  expect(viewOption("chart", { form: "line" })).toEqual({ label: "图表", icon: ChartLine });
  expect(viewOption("chart", { form: "bar" })).toEqual({ label: "图表", icon: BarChart3 });
  expect(viewOption("chart", { form: "combo" })).toEqual({
    label: "图表",
    icon: ChartNoAxesCombined,
  });
  expect(viewOption("chart", { form: "rank" })).toEqual({
    label: "图表",
    icon: ChartBarDecreasing,
  });
  expect(viewOption("chart", { form: "matrix" })).toEqual({ label: "透视表", icon: Grid3X3 });
});

test("6 指标宽表在多选器勾选 3 列并将一列柱切为线，保存携带完整 plot，切回表格保留全部 6 列，再切回图表无损还原", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const host: CardHost = { saveView: (s) => void saved.push(planned(s)) };
  const { container } = render(<CrystalBoxCard payload={wideSixMeasures} host={host} />);

  expect(stage(container)).toBe("table");
  expect(container.querySelectorAll("thead th")).toHaveLength(7);

  await click(presentation(container, "图表"));
  expect(stage(container)).toBe("chart");
  expect(measureOf(container)).toBe("入职人数1/6");

  const editor = await openPlotEditor(container);
  await click(button(editor, "离职人数"));
  await click(button(editor, "在职人数"));
  expect(measureOf(container)).toBe("已绘制 3/6 项");

  expect(button(editor, "离职率").hasAttribute("disabled")).toBe(true);
  expect(button(editor, "离职率").getAttribute("title")).toBe("一张图最多两种量纲");
  expect(button(editor, "平均司龄").hasAttribute("disabled")).toBe(true);
  expect(editor.querySelector("[data-plot-limit]")?.textContent).toContain("一张图最多两种量纲");

  await click(labelled(editor, "将「入职人数」设为折线"));
  await pressEscape();

  await click(button(container, "存为视图"));
  expect(saved).toEqual([
    {
      default_view: "chart",
      plot: {
        kind: "series",
        layers: [
          { measure: "hires", mark: "line" },
          { measure: "leavers" },
          { measure: "headcount" },
        ],
      },
    },
  ]);

  await click(presentation(container, "表格"));
  expect(stage(container)).toBe("table");
  expect(container.querySelectorAll("thead th")).toHaveLength(7);

  await click(presentation(container, "图表"));
  expect(stage(container)).toBe("chart");
  expect(measureOf(container)).toBe("已绘制 3/6 项");
  const reopened = await openPlotEditor(container);
  expect(labelled(reopened, "将「入职人数」设为折线").getAttribute("aria-pressed")).toBe("true");
});

test("单指标流量柱状图通过统一图型切换一键切为折线图，重复点击已激活图型保持恒等", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={monthlyHiresFlow}
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "bar",
  );
  expect(container.querySelector('[data-slot="chart-legend"]')).toBeNull();
  const formSwitch = labelled(container, "图型");
  expect(button(formSwitch, "柱状图").getAttribute("aria-pressed")).toBe("true");
  await click(button(formSwitch, "折线图"));

  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  expect(button(formSwitch, "折线图").getAttribute("aria-pressed")).toBe("true");
  // Clicking the already active form is strictly idempotent.
  await click(button(formSwitch, "折线图"));
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  expect(button(formSwitch, "折线图").getAttribute("aria-pressed")).toBe("true");
  await click(button(container, "存为视图"));
  expect(saved).toEqual([
    {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "hires", mark: "line" }] },
    },
  ]);
});

test("单指标分类图可在排行条、柱状图与折线图间自由切换，不再出现「坐标图」术语", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={singleMeasureCategory}
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[data-slot="chart-canvas"]')).toBeNull();
  const formSwitch = labelled(container, "图型");
  expect(formSwitch.textContent).not.toContain("坐标图");
  expect(button(formSwitch, "排行条").getAttribute("aria-pressed")).toBe("true");

  await click(button(formSwitch, "柱状图"));
  expect(button(formSwitch, "柱状图").getAttribute("aria-pressed")).toBe("true");
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "headcount", mark: "bar" }] },
  });

  await click(button(formSwitch, "折线图"));
  expect(button(formSwitch, "折线图").getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
  });

  await click(button(formSwitch, "排行条"));
  expect(button(formSwitch, "排行条").getAttribute("aria-pressed")).toBe("true");
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "rank", measure: "headcount" },
  });
});

test("表格表头勾选 2 列数值列后出现绘图按钮，点击一键进图；不兼容第 3 量纲禁用；切回表格保留全部列", async () => {
  const { container } = render(<CrystalBoxCard payload={wideSixMeasures} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[data-slot="table-plot-bar"]')).toBeNull();

  await click(labelled(container, "选择「入职人数」绘图"));
  await click(labelled(container, "选择「在职人数」绘图"));
  const bar = container.querySelector('[data-slot="table-plot-bar"]')!;
  expect(bar.textContent).toContain("已选 2 列");
  expect(labelled(container, "选择「离职率」绘图").hasAttribute("disabled")).toBe(true);

  await click(button(bar, "绘图"));
  expect(stage(container)).toBe("chart");
  expect(measureOf(container)).toBe("已绘制 2/6 项");

  await click(presentation(container, "表格"));
  expect(stage(container)).toBe("table");
  expect(container.querySelectorAll("thead th")).toHaveLength(7);
  expect(container.querySelector('[data-slot="table-plot-bar"]')).toBeNull();
});

test("固定读数卡支持在表中定位，独立于实名下钻权限", () => {
  const point = { row: 1, column: "headcount" };
  const located: unknown[] = [];
  const { getByRole } = render(
    <ReadoutCard
      model={{
        header: "2026年10月",
        rows: [{ series: 0, name: "在职人数", value: "1,234", point }],
      }}
      dark={false}
      pinned
      onLocatePoint={(p) => located.push(p)}
    />,
  );
  fireEvent.click(getByRole("button", { name: READOUT_LOCATE_ACTION }));
  expect(located).toEqual([point]);
});

test("图表 ↔ 表格双向溯源定位：排行行在表中定位标亮对应单元格，表格点选切图高亮对应项，非当前层列静默不生效，Esc 或清除清空", async () => {
  const { container, rerender } = render(<CrystalBoxCard payload={singleMeasureCategory} />);
  expect(stage(container)).toBe("chart");

  await click(labelled(container, "在表中定位：Org B"));
  expect(stage(container)).toBe("table");
  const highlightedCell = container.querySelector('tbody td[data-highlighted="true"]');
  expect(highlightedCell?.textContent).toContain("800");

  await click(button(container, "清除定位"));
  expect(container.querySelector('[data-highlighted="true"]')).toBeNull();

  const orgACell = Array.from(container.querySelectorAll("tbody tr"))
    .find((tr) => tr.textContent?.includes("Org A"))!
    .querySelector("td:nth-child(2)")!;
  await click(orgACell);
  expect(orgACell.getAttribute("data-highlighted")).toBe("true");
  await click(button(container, "在图中定位"));
  expect(stage(container)).toBe("chart");
  const litRow = container.querySelector('tbody tr[data-highlighted="true"]');
  expect(litRow?.textContent).toContain("Org A");

  await pressEscape();
  expect(container.querySelector('[data-highlighted="true"]')).toBeNull();

  await click(labelled(container, "在表中定位：Org A"));
  expect(container.querySelector('td[data-highlighted="true"]')).not.toBeNull();
  rerender(<CrystalBoxCard payload={{ ...singleMeasureCategory, run_id: "run-next" }} />);
  expect(container.querySelector('[data-highlighted="true"]')).toBeNull();
  cleanup();

  const wide = render(<CrystalBoxCard payload={wideSixMeasures} />);
  const rateCell = wide.container.querySelector("tbody tr:first-child td:nth-child(5)")!;
  expect(rateCell.textContent).toContain("1.7%");
  await click(rateCell);
  expect(rateCell.getAttribute("data-highlighted")).toBe("true");
  await click(button(wide.container, "在图中定位"));
  expect(stage(wide.container)).toBe("chart");
  expect(
    wide.container
      .querySelector('[data-slot="chart-canvas"]')
      ?.getAttribute("data-highlighted-index"),
  ).toBeNull();
});

test("多系列读数卡同时存在实名下钻与在表中定位时互不干扰；排行态勾选第 2 项自动平滑切至多指标图", async () => {
  const points = [
    { row: 0, column: "hires" },
    { row: 0, column: "leavers" },
  ];
  const drilled: unknown[] = [];
  const located: unknown[] = [];
  const { getByRole } = render(
    <ReadoutCard
      model={{
        header: "2026年9月",
        rows: [
          { series: 0, name: "入职人数", value: "45", point: points[0] },
          { series: 1, name: "离职人数", value: "20", point: points[1] },
        ],
      }}
      dark={false}
      pinned
      onRowClick={(p) => drilled.push(p)}
      onLocatePoint={(p) => located.push(p)}
    />,
  );
  fireEvent.click(getByRole("button", { name: /^入职人数/ }));
  fireEvent.click(getByRole("button", { name: `${READOUT_LOCATE_ACTION}：离职人数` }));
  expect(drilled).toEqual([points[0]]);
  expect(located).toEqual([points[1]]);
  cleanup();

  const rankSaved: (ViewPresentation | undefined)[] = [];
  const rankedTwo = {
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart" as const,
        plot: { kind: "rank" as const, measure: "headcount" },
      },
    },
  };
  const { container } = render(
    <CrystalBoxCard
      payload={rankedTwo}
      host={{ saveView: (s) => void rankSaved.push(planned(s)) }}
    />,
  );
  const editor = await openPlotEditor(container);
  await click(button(editor, "离职率"));
  await pressEscape();
  expect(measureOf(container)).toBe("全部指标");
  await click(button(container, "存为视图"));
  expect(rankSaved).toEqual([
    {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "headcount" }, { measure: "leave_rate" }] },
    },
  ]);
});

test("选满 4 项同量纲指标后第 5 项被禁用并提示上限；透视矩阵单元格支持在表中定位", async () => {
  const fiveSameUnit: CrystalBoxPayload = {
    ...wideSixMeasures,
    columns: [
      clockCol,
      ...["m1", "m2", "m3", "m4", "m5"].map((key, i) => ({
        key,
        title: `指标${i + 1}`,
        scalar: "number" as const,
        role: "measure" as const,
        quantity: "stock" as const,
        suppressible: true,
      })),
    ],
    rows: ["2026-09", "2026-10", "2026-11"].map((c, r) => ({
      __clock_label: { value: c },
      m1: { value: 10 + r },
      m2: { value: 20 + r },
      m3: { value: 30 + r },
      m4: { value: 40 + r },
      m5: { value: 50 + r },
    })),
  };
  const { container } = render(<CrystalBoxCard payload={fiveSameUnit} />);
  await click(presentation(container, "图表"));
  const editor = await openPlotEditor(container);
  await click(button(editor, "指标2"));
  await click(button(editor, "指标3"));
  await click(button(editor, "指标4"));
  expect(button(editor, "指标5").hasAttribute("disabled")).toBe(true);
  expect(button(editor, "指标5").getAttribute("title")).toBe("最多同图 4 项指标");
  expect(editor.querySelector("[data-plot-limit]")?.textContent).toContain("最多同图 4 项指标");
  cleanup();

  const levelCol: OutputColumn = {
    key: "level",
    title: "职级",
    scalar: "string",
    role: "dimension",
    suppressible: false,
  };
  const matrixPayload: CrystalBoxPayload = {
    ...singleMeasureCategory,
    columns: [pointCard.columns[0]!, levelCol, pointCard.columns[1]!],
    rows: [
      { org_name: { value: "Org A" }, level: { value: "P5" }, headcount: { value: 120 } },
      { org_name: { value: "Org A" }, level: { value: "P6" }, headcount: { value: 85 } },
      { org_name: { value: "Org B" }, level: { value: "P5" }, headcount: { value: 60 } },
      { org_name: { value: "Org B" }, level: { value: "P6" }, headcount: { value: 42 } },
    ],
  };
  const mat = render(<CrystalBoxCard payload={matrixPayload} />);
  expect(stage(mat.container)).toBe("matrix");
  await click(labelled(mat.container, "在表中定位：Org B / P6"));
  expect(stage(mat.container)).toBe("table");
  expect(mat.container.querySelector('tbody td[data-highlighted="true"]')?.textContent).toContain(
    "42",
  );
});

test("打开已保存的 2 层显式 mark: bar 图表后，仅修改第一层为 line，保存时第二层仍保留显式 mark: bar", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const savedTwoBars: CrystalBoxPayload = {
    ...wideSixMeasures,
    view_spec: {
      ...wideSixMeasures.view_spec,
      presentation: {
        default_view: "chart",
        plot: {
          kind: "series",
          layers: [
            { measure: "hires", mark: "bar" },
            { measure: "headcount", mark: "bar" },
          ],
        },
      },
    },
  };
  const { container } = render(
    <CrystalBoxCard
      payload={savedTwoBars}
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "bar",
  );

  const editor = await openPlotEditor(container);
  await click(labelled(editor, "将「入职人数」设为折线"));
  await pressEscape();
  await click(button(container, "存为视图"));
  expect(saved).toEqual([
    {
      default_view: "chart",
      plot: {
        kind: "series",
        layers: [
          { measure: "hires", mark: "line" },
          { measure: "headcount", mark: "bar" },
        ],
      },
    },
  ]);

  await click(labelled(container, "将「入职人数」切换为柱状"));
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [
        { measure: "hires", mark: "bar" },
        { measure: "headcount", mark: "bar" },
      ],
    },
  });
});

test("差值排行条支持「在表中定位」并高亮对应单元格，但严格不暴露实名下钻", async () => {
  const drilled: unknown[] = [];
  const deltaRankPayload: CrystalBoxPayload = {
    ...singleMeasureCategory,
    columns: singleMeasureCategory.columns.map((c) =>
      c.role === "measure" ? { ...c, drilldown: { kind: "records", dimensions: [] } } : c,
    ),
    view_spec: {
      ...singleMeasureCategory.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "headcount", value: "delta" },
      },
    },
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [headcountPair],
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A" },
          current_value: 1200,
          reference_value: 1100,
          diff: 100,
          pct_change: 100 / 1100,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B" },
          current_value: 800,
          reference_value: 850,
          diff: -50,
          pct_change: -50 / 850,
        },
      ],
    },
  };
  const { container } = render(
    <CrystalBoxCard
      payload={deltaRankPayload}
      host={{ drilldown: (cell) => void drilled.push(cell) }}
    />,
  );
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[aria-label^="查看明细"]')).toBeNull();
  await click(container.querySelector("tbody tr")!);
  expect(drilled).toEqual([]);

  await click(labelled(container, "在表中定位：Org B"));
  expect(stage(container)).toBe("table");
  const litCell = container.querySelector('tbody td[data-highlighted="true"]');
  expect(litCell?.textContent).toContain("800");

  await click(button(container, "在图中定位"));
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('tbody tr[data-highlighted="true"]')?.textContent).toContain(
    "Org B",
  );
});

test("矩阵全部受保护退回表格时保留降级原因与指标切换器，切到可读指标后立即可见矩阵", async () => {
  const levelCol: OutputColumn = {
    key: "level",
    title: "职级",
    scalar: "string",
    role: "dimension",
    suppressible: false,
  };
  const suppressedMatrix: CrystalBoxPayload = {
    ...pointCard,
    primary_measure: "headcount",
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "matrix", measure: "headcount" },
      },
    },
    columns: [pointCard.columns[0]!, levelCol, pointCard.columns[1]!, pointCard.columns[2]!],
    rows: [
      {
        org_name: { value: "Org A" },
        level: { value: "P5" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: 0.04 },
      },
      {
        org_name: { value: "Org A" },
        level: { value: "P6" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: 0.03 },
      },
      {
        org_name: { value: "Org B" },
        level: { value: "P5" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: 0.06 },
      },
      {
        org_name: { value: "Org B" },
        level: { value: "P6" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: 0.02 },
      },
    ],
  };

  const { container } = render(<CrystalBoxCard payload={suppressedMatrix} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[data-chart-hint="undrawable"]')?.textContent).toContain(
    "没有可用数值",
  );
  expect(measureOf(container)).toBe("在职人数");

  const editor = await openPlotEditor(container);
  await click(button(editor, "离职率"));
  expect(stage(container)).toBe("matrix");
  expect(container.querySelector('[data-chart-hint="undrawable"]')).toBeNull();
});

test("表格单元格提供键盘可达的「在图中定位」按钮，且表内搜索过滤掉定位行时显示提示并可一键清除筛选", async () => {
  const searchableSingle: CrystalBoxPayload = {
    ...wide,
    rows: wide.rows.map(({ org_name, headcount }) => ({
      org_name: org_name!,
      headcount: headcount!,
    })),
    columns: wide.columns
      .slice(0, 2)
      .map((c) =>
        c.role === "measure" ? { ...c, drilldown: { kind: "records", dimensions: [] } } : c,
      ),
  };
  const drilled: unknown[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={searchableSingle}
      host={{ drilldown: (cell) => void drilled.push(cell) }}
    />,
  );
  expect(stage(container)).toBe("chart");

  await click(labelled(container, "在表中定位：分组 15"));
  expect(stage(container)).toBe("table");
  expect(container.querySelector('tbody td[data-highlighted="true"]')?.textContent).toContain("15");

  const searchInput = labelled(container, "筛选表内数据") as HTMLInputElement;
  await type(searchInput, "分组 2");
  const notice = container.querySelector('[data-slot="highlight-notice"]');
  expect(notice?.textContent).toContain("所定位的记录已被当前筛选隐藏");
  expect(container.querySelector('tbody td[data-highlighted="true"]')).toBeNull();

  const filteredCell = container.querySelector("tbody [data-drilldown-cell]")!;
  await click(filteredCell);
  expect(drilled).toEqual([
    {
      measure: "headcount",
      row: searchableSingle.rows.findIndex((r) => r.org_name?.value === "分组 2"),
    },
  ]);
  drilled.length = 0;
  await click(button(notice!, "清除筛选"));
  expect(searchInput.value).toBe("");
  expect(container.querySelector('[data-slot="highlight-notice"]')).toBeNull();
  expect(container.querySelector('tbody td[data-highlighted="true"]')?.textContent).toContain("15");

  const row14 = Array.from(container.querySelectorAll("tbody tr")).find((tr) =>
    tr.textContent?.includes("分组 14"),
  )!;
  const cellLocateBtn = labelled(row14, "在图中定位「在职人数」");
  expect(cellLocateBtn.tagName).toBe("BUTTON");
  await click(cellLocateBtn);
  expect(drilled).toEqual([]);
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('tbody tr[data-highlighted="true"]')?.textContent).toContain(
    "分组 14",
  );
  cleanup();

  const overCap: CrystalBoxPayload = {
    ...singleMeasureCategory,
    rows: Array.from({ length: 505 }, (_, i) => ({
      org_name: { value: `部门_${String(i + 1).padStart(3, "0")}` },
      headcount: { value: 1000 - i },
    })),
  };
  const capView = render(<CrystalBoxCard payload={overCap} />);
  await click(button(capView.container, "展示全部 505 项"));
  await click(labelled(capView.container, "在表中定位：部门_505"));
  expect(stage(capView.container)).toBe("table");
  expect(capView.container.querySelector('[data-slot="highlight-notice"]')?.textContent).toContain(
    "所定位的记录位于第 505 行（当前仅展示前 500 行），可搜索筛选定位",
  );
});

test("窄屏（240px）下有序分类显式折线图仍渲染 ECharts 画布，不退化为 RankRows 横条", () => {
  const levels = [
    "初级一档",
    "初级二档",
    "中级一档",
    "中级二档",
    "高级一档",
    "高级二档",
    "专家一档",
    "资深专家",
  ];
  const orderedLine: CrystalBoxPayload = {
    ...singleMeasureCategory,
    view_spec: {
      ...singleMeasureCategory.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
      },
    },
    columns: [
      {
        key: "job_level",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: levels,
        suppressible: false,
      },
      singleMeasureCategory.columns[1]!,
    ],
    rows: levels.map((lv, i) => ({
      job_level: { value: lv },
      headcount: { value: 50 + i * 20 },
    })),
  };

  render(<i />);
  const measured = spyOn(HTMLElement.prototype, "getBoundingClientRect");
  measured.mockReturnValue({ width: 240, height: 300 } as DOMRect);
  try {
    const { container } = render(<CrystalBoxCard payload={orderedLine} />);
    expect(stage(container)).toBe("chart");
    expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
      "line",
    );
    expect(container.querySelector('[data-slot="chart-canvas"]')).not.toBeNull();
    expect(container.querySelector('[data-stage="chart"] table')).toBeNull();
  } finally {
    measured.mockRestore();
  }
});

test("前 15 项无读数退回表格时仍显示「展示全部 39 项」按钮，点击后图表立即恢复展示", async () => {
  const sparse39: CrystalBoxPayload = {
    ...singleMeasureCategory,
    view_spec: {
      ...singleMeasureCategory.view_spec,
      sort: [{ column: "org_name", direction: "asc" }],
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "headcount" },
      },
    },
    rows: Array.from({ length: 39 }, (_, i) => ({
      org_name: { value: `年龄_${String(21 + i).padStart(2, "0")}` },
      headcount: i === 38 ? { value: 66 } : { value: null, suppressed: true },
    })),
  };

  const { container } = render(<CrystalBoxCard payload={sparse39} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[data-chart-hint="undrawable"]')?.textContent).toContain(
    "前 15 项",
  );
  const expandBtn = button(container, "展示全部 39 项");
  await click(expandBtn);

  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[data-chart-hint="undrawable"]')).toBeNull();
  expect(button(container, "收起为前 15 项")).toBeTruthy();
});

test("9 组分组趋势默认 1 期退回表格，通过 SeriesPicker 勾选第 9 组后图表立即恢复成图", async () => {
  const nineGroupTrend: CrystalBoxPayload = {
    ...wideSixMeasures,
    title: "各组织在职趋势",
    clock: { kind: "series", points: ["2026-10", "2026-11"] },
    meta: { ...wideSixMeasures.meta, clock_points: ["2026-10", "2026-11"] },
    run_facts: { ...wideSixMeasures.run_facts, clock_points: ["2026-10", "2026-11"] },
    view_spec: {
      ...wideSixMeasures.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
      },
    },
    columns: [clockCol, pointCard.columns[0]!, pointCard.columns[1]!],
    rows: [
      ...Array.from({ length: 8 }, (_, i) => ({
        __clock_label: { value: "2026-11" },
        org_name: { value: `组织${i + 1}` },
        headcount: { value: (8 - i) * 100 },
      })),
      {
        __clock_label: { value: "2026-10" },
        org_name: { value: "组织9" },
        headcount: { value: 10 },
      },
      {
        __clock_label: { value: "2026-11" },
        org_name: { value: "组织9" },
        headcount: { value: 15 },
      },
    ],
  };

  const { container } = render(<CrystalBoxCard payload={nineGroupTrend} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[data-chart-hint="undrawable"]')?.textContent).toContain(
    "1 个观察时点",
  );

  await click(button(container, "对比项 6/9"));
  const picker = document.querySelector('[role="dialog"][aria-label="选择趋势对比项"]')!;
  await click(button(picker, "组织9"));
  await pressEscape();

  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[data-chart-hint="undrawable"]')).toBeNull();
});

test("有序分类双轴图在 PlotEditor 与 ChartLegend 中主轴与副轴（默认 point）均允许切换柱/线", async () => {
  const levels = ["初级", "中级", "高级", "专家"];
  const orderedDualAxis: CrystalBoxPayload = {
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: {
          kind: "series",
          layers: [{ measure: "headcount" }, { measure: "leave_rate" }],
        },
      },
    },
    columns: [
      {
        key: "job_level",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: levels,
        suppressible: false,
      },
      pointCard.columns[1]!,
      pointCard.columns[2]!,
    ],
    rows: levels.map((lv, i) => ({
      job_level: { value: lv },
      headcount: { value: 100 + i * 50 },
      leave_rate: { value: 0.08 - i * 0.015 },
    })),
  };

  const saved: (ViewPresentation | undefined)[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={orderedDualAxis}
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  expect(stage(container)).toBe("chart");

  expect(labelled(container, "将「在职人数」切换为折线")).toBeTruthy();
  expect(labelled(container, "将「离职率」切换为柱状")).toBeTruthy();
  expect(labelled(container, "将「离职率」切换为折线")).toBeTruthy();

  const editor = await openPlotEditor(container);
  expect(labelled(editor, "将「在职人数」设为柱状").getAttribute("aria-pressed")).toBe("true");
  const rateBarBtn = labelled(editor, "将「离职率」设为柱状");
  const rateLineBtn = labelled(editor, "将「离职率」设为折线");
  expect(rateBarBtn.getAttribute("aria-pressed")).toBe("false");
  expect(rateLineBtn.getAttribute("aria-pressed")).toBe("false");

  await click(rateLineBtn);
  await pressEscape();
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "combo",
  );
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate", mark: "line" }],
    },
  });

  await click(labelled(container, "将「离职率」切换为柱状"));
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate", mark: "bar" }],
    },
  });
});

test("同名趋势分组（真实字符串「未分类」与 null）在 SeriesPicker 中以结构化键去重且点击可恢复成图", async () => {
  const clockCol: OutputColumn = {
    key: "__clock_label",
    title: "月份",
    scalar: "string",
    role: "clock",
    suppressible: false,
  };
  const rows = [
    ...Array.from({ length: 7 }, (_, i) => ({
      __clock_label: { value: "2026-11" },
      org_name: { value: `组${i + 1}` },
      headcount: { value: 100 - i },
    })),
    {
      __clock_label: { value: "2026-10" },
      org_name: { value: "未分类" },
      headcount: { value: 10 },
    },
    {
      __clock_label: { value: "2026-11" },
      org_name: { value: "未分类" },
      headcount: { value: 15 },
    },
    { __clock_label: { value: "2026-11" }, org_name: { value: null }, headcount: { value: 5 } },
  ];
  const collidingTrend: CrystalBoxPayload = {
    ...pointCard,
    primary_measure: "headcount",
    meta: { ...pointCard.meta, clock_points: ["2026-10", "2026-11"] },
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "series", layers: [{ measure: "headcount" }] },
      },
    },
    columns: [clockCol, pointCard.columns[0]!, pointCard.columns[1]!],
    rows,
  };
  const errors: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    const { container } = render(<CrystalBoxCard payload={collidingTrend} />);
    expect(stage(container)).toBe("table");

    await click(button(container, "对比项 6/9"));
    const dialog = document.body.querySelector(
      '[role="dialog"][aria-label="选择趋势对比项"]',
    ) as HTMLElement;
    expect(button(dialog, "未分类")).toBeTruthy();
    expect(button(dialog, "未分类（空值）")).toBeTruthy();
    expect(errors.some((e) => e.includes("same key"))).toBe(false);

    await click(button(dialog, "未分类"));
    await pressEscape();
    expect(stage(container)).toBe("chart");
  } finally {
    console.error = origError;
  }
});

test("差值排行切换至未配对指标时自动退为当前值排行，保留图表与选择器且保存声明有效", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const partialCompare: CrystalBoxPayload = {
    ...pointCard,
    primary_measure: "headcount",
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "headcount", value: "delta" },
      },
    },
    columns: [pointCard.columns[0]!, pointCard.columns[1]!, pointCard.columns[2]!],
    comparison: {
      kind: "peer",
      comparable: true,
      current_label: "当前",
      reference_label: "对照",
      formula: "current - reference",
      reference_run_id: "ref-run",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [headcountPair],
      unpaired_measures: { current: ["离职率"], reference: [] },
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A" },
          current_value: 1200,
          reference_value: 1100,
          diff: 100,
          pct_change: 100 / 1100,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B" },
          current_value: 800,
          reference_value: 850,
          diff: -50,
          pct_change: -50 / 850,
        },
      ],
    },
  };
  const { container } = render(
    <CrystalBoxCard
      payload={partialCompare}
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  expect(stage(container)).toBe("chart");
  await click(labelled(container, "切换指标，当前为在职人数"));
  const menu = document.body.querySelector('[role="menu"]') as HTMLElement;
  await click(menu.querySelector('[role="menuitemradio"]:last-child')!);

  expect(stage(container)).toBe("chart");
  expect(labelled(container, "切换指标，当前为离职率")).toBeTruthy();

  await click(button(container, "存为视图"));
  expect(saved).toEqual([
    {
      default_view: "chart",
      plot: { kind: "rank", measure: "leave_rate" },
    },
  ]);
});

test("差值排行切至表格后存为视图不携带对比专属 rank(delta)，切回图表仍保留差值排行", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const deltaRankCard: CrystalBoxPayload = {
    ...pointCard,
    primary_measure: "headcount",
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "headcount", value: "delta" },
      },
    },
    columns: [pointCard.columns[0]!, pointCard.columns[1]!],
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref-run",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [headcountPair],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A" },
          current_value: 1200,
          reference_value: 1100,
          diff: 100,
          pct_change: 100 / 1100,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B" },
          current_value: 800,
          reference_value: 850,
          diff: -50,
          pct_change: -50 / 850,
        },
      ],
    },
  };
  const { container } = render(
    <CrystalBoxCard
      payload={deltaRankCard}
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  expect(stage(container)).toBe("chart");

  await click(presentation(container, "表格"));
  expect(stage(container)).toBe("table");
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({ default_view: "table" });

  await click(presentation(container, "图表"));
  expect(stage(container)).toBe("chart");
  expect(button(container, "分组对比")).toBeTruthy();
});

test("可比透视矩阵切至柱状图/折线图后仍保留图型切换器，可一键返回透视表或排行条", async () => {
  const comparableMatrix: CrystalBoxPayload = {
    ...pointCard,
    primary_measure: "headcount",
    columns: [
      pointCard.columns[0]!,
      {
        key: "job_level_band",
        title: "职级序列",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      pointCard.columns[1]!,
    ],
    rows: [
      {
        org_name: { value: "Org A" },
        job_level_band: { value: "专业" },
        headcount: { value: 900 },
      },
      {
        org_name: { value: "Org A" },
        job_level_band: { value: "管理" },
        headcount: { value: 300 },
      },
      {
        org_name: { value: "Org B" },
        job_level_band: { value: "专业" },
        headcount: { value: 600 },
      },
      {
        org_name: { value: "Org B" },
        job_level_band: { value: "管理" },
        headcount: { value: 200 },
      },
    ],
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref-run",
      reference_row_count: 4,
      suppressed_delta_count: 0,
      measure_pairs: [headcountPair],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A", job_level_band: "专业" },
          current_value: 900,
          reference_value: 850,
          diff: 50,
          pct_change: 50 / 850,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A", job_level_band: "管理" },
          current_value: 300,
          reference_value: 280,
          diff: 20,
          pct_change: 20 / 280,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B", job_level_band: "专业" },
          current_value: 600,
          reference_value: 620,
          diff: -20,
          pct_change: -20 / 620,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B", job_level_band: "管理" },
          current_value: 200,
          reference_value: 210,
          diff: -10,
          pct_change: -10 / 210,
        },
      ],
    },
  };
  const { container } = render(<CrystalBoxCard payload={comparableMatrix} />);
  expect(stage(container)).toBe("matrix");

  const kindSwitch = labelled(container, "图型");
  await click(button(kindSwitch, "柱状图"));
  expect(stage(container)).toBe("chart");
  expect(button(container, "显示差值")).toBeTruthy();

  const afterSwitch = labelled(container, "图型");
  expect(button(afterSwitch, "透视表")).toBeTruthy();
  await click(button(afterSwitch, "透视表"));
  expect(stage(container)).toBe("matrix");
});

test("多指标分类全受保护退表时向读者呈现协议的数据不足原因而非结构超限文案", () => {
  const allSuppressed: CrystalBoxPayload = {
    ...pointCard,
    primary_measure: "headcount",
    view_spec: {
      ...pointCard.view_spec,
      presentation: { default_view: "chart" },
    },
    columns: [pointCard.columns[0]!, pointCard.columns[1]!, pointCard.columns[2]!],
    rows: [
      {
        org_name: { value: "信息技术" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: null, suppressed: true },
      },
      {
        org_name: { value: "法务合规" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: null, suppressed: true },
      },
      {
        org_name: { value: "财务" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: null, suppressed: true },
      },
    ],
  };
  const { container } = render(<CrystalBoxCard payload={allSuppressed} />);
  expect(stage(container)).toBe("table");
  const hint = container.querySelector('[data-chart-hint="coverage"]')?.textContent ?? "";
  expect(hint).toContain("没有可用数值");
  expect(hint).not.toContain("图表无法完整展示所选指标");
});

test("初始以表格或指标卡打开且携带对比专属 rank(delta) 时，直接点击保存发送单侧声明，同时卡内切回图表仍保留差值排行", async () => {
  const makeCard = (default_view: "table" | "kpi"): CrystalBoxPayload => ({
    ...pointCard,
    primary_measure: "headcount",
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view,
        plot: { kind: "rank", measure: "headcount", value: "delta" },
      },
    },
    columns: [pointCard.columns[0]!, pointCard.columns[1]!],
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref-run",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [headcountPair],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A" },
          current_value: 1200,
          reference_value: 1100,
          diff: 100,
          pct_change: 100 / 1100,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B" },
          current_value: 800,
          reference_value: 850,
          diff: -50,
          pct_change: -50 / 850,
        },
      ],
    },
  });

  const savedTable: (ViewPresentation | undefined)[] = [];
  const tableView = render(
    <CrystalBoxCard
      payload={makeCard("table")}
      host={{ saveView: (s) => void savedTable.push(planned(s)) }}
    />,
  );
  expect(stage(tableView.container)).toBe("table");
  await click(button(tableView.container, "存为视图"));
  expect(savedTable).toEqual([{ default_view: "table" }]);
  await click(presentation(tableView.container, "图表"));
  expect(stage(tableView.container)).toBe("chart");
  expect(button(tableView.container, "分组对比")).toBeTruthy();
  tableView.unmount();

  const savedKpi: (ViewPresentation | undefined)[] = [];
  const kpiView = render(
    <CrystalBoxCard
      payload={makeCard("kpi")}
      host={{ saveView: (s) => void savedKpi.push(planned(s)) }}
    />,
  );
  expect(stage(kpiView.container)).toBe("kpi");
  await click(button(kpiView.container, "存为视图"));
  expect(savedKpi).toEqual([{ default_view: "kpi" }]);
});

test("多指标可比矩阵在展开卡片与桌面瓦片均提供完整图种切换，且与指标选择器正交独立", async () => {
  const multiMeasureMatrix: CrystalBoxPayload = {
    ...pointCard,
    primary_measure: "headcount",
    view_spec: {
      ...pointCard.view_spec,
      presentation: { plot: { kind: "matrix", measure: "headcount" } },
    },
    columns: [
      pointCard.columns[0]!,
      {
        key: "job_level_band",
        title: "职级序列",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      pointCard.columns[1]!,
      pointCard.columns[2]!,
    ],
    rows: [
      {
        org_name: { value: "Org A" },
        job_level_band: { value: "专业" },
        headcount: { value: 900 },
        leave_rate: { value: 0.04 },
      },
      {
        org_name: { value: "Org A" },
        job_level_band: { value: "管理" },
        headcount: { value: 300 },
        leave_rate: { value: 0.02 },
      },
      {
        org_name: { value: "Org B" },
        job_level_band: { value: "专业" },
        headcount: { value: 600 },
        leave_rate: { value: 0.06 },
      },
      {
        org_name: { value: "Org B" },
        job_level_band: { value: "管理" },
        headcount: { value: 200 },
        leave_rate: { value: 0.03 },
      },
    ],
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref-run",
      reference_row_count: 4,
      suppressed_delta_count: 0,
      measure_pairs: [
        headcountPair,
        {
          current: { key: "leave_rate", title: "离职率" },
          reference: { key: "leave_rate", title: "离职率" },
        },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A", job_level_band: "专业" },
          current_value: 900,
          reference_value: 850,
          diff: 50,
          pct_change: 50 / 850,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A", job_level_band: "管理" },
          current_value: 300,
          reference_value: 280,
          diff: 20,
          pct_change: 20 / 280,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B", job_level_band: "专业" },
          current_value: 600,
          reference_value: 620,
          diff: -20,
          pct_change: -20 / 620,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B", job_level_band: "管理" },
          current_value: 200,
          reference_value: 210,
          diff: -10,
          pct_change: -10 / 210,
        },
      ],
    },
  };

  const full = render(<CrystalBoxCard payload={multiMeasureMatrix} />);
  expect(stage(full.container)).toBe("matrix");
  expect(labelled(full.container, "切换指标，当前为在职人数")).toBeTruthy();
  await click(button(labelled(full.container, "图型"), "柱状图"));
  expect(stage(full.container)).toBe("chart");
  await click(button(labelled(full.container, "图型"), "排行条"));
  expect(stage(full.container)).toBe("chart");
  await click(button(labelled(full.container, "图型"), "透视表"));
  expect(stage(full.container)).toBe("matrix");
  full.unmount();

  const tools = document.body.appendChild(document.createElement("div"));
  try {
    const tile = render(
      <CrystalBoxCard payload={multiMeasureMatrix} variant="tile" tools={tools} />,
    );
    expect(stage(tile.container)).toBe("matrix");
    await click(labelled(tools, "图型"));
    const menu = document.body.querySelector('[role="menu"]') as HTMLElement;
    await click(button(menu, "柱状图"));
    expect(stage(tile.container)).toBe("chart");
    await click(labelled(tools, "图型"));
    const menu2 = document.body.querySelector('[role="menu"]') as HTMLElement;
    await click(button(menu2, "透视表"));
    expect(stage(tile.container)).toBe("matrix");
  } finally {
    tools.remove();
  }
});

test("紧凑瓦片（对话卡/看板瓦片）单指标趋势、有序分类与普通分类均可一键切换排行条/柱状图/折线图", async () => {
  const orderedLevels: CrystalBoxPayload = {
    ...singleMeasureCategory,
    columns: [
      {
        key: "job_level",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: ["P5", "P6", "P7"],
        suppressible: false,
      },
      singleMeasureCategory.columns[1]!,
    ],
    rows: [
      { job_level: { value: "P5" }, headcount: { value: 100 } },
      { job_level: { value: "P6" }, headcount: { value: 180 } },
      { job_level: { value: "P7" }, headcount: { value: 90 } },
    ],
  };

  render(<i />);
  for (const [payload, initialForm, targetForm, expectedAttr] of [
    [monthlyHiresFlow, "bar", "折线图", "line"],
    [orderedLevels, "bar", "折线图", "line"],
    [singleMeasureCategory, "bar", "折线图", "line"],
  ] as const) {
    const tools = document.body.appendChild(document.createElement("div"));
    try {
      const tile = render(<CrystalBoxCard payload={payload} variant="tile" tools={tools} />);
      expect(stage(tile.container)).toBe("chart");
      expect(
        tile.container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form"),
      ).toBe(initialForm);
      await click(labelled(tools, "图型"));
      const menu = document.body.querySelector('[role="menu"]') as HTMLElement;
      await click(button(menu, targetForm));
      expect(
        tile.container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form"),
      ).toBe(expectedAttr);
      tile.unmount();
    } finally {
      tools.remove();
    }
  }
});

test("完整卡片多指标 3 层组合图 → 排行条 → 组合图无损恢复，且「全部指标」保留显式 mark", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const threeFlows: CrystalBoxPayload = {
    ...pointCard,
    columns: [
      pointCard.columns[0]!,
      wideSixMeasures.columns[1]!,
      wideSixMeasures.columns[2]!,
      wideSixMeasures.columns[3]!,
    ],
    rows: [
      {
        org_name: { value: "Org A" },
        hires: { value: 45 },
        leavers: { value: 20 },
        headcount: { value: 1200 },
      },
      {
        org_name: { value: "Org B" },
        hires: { value: 30 },
        leavers: { value: 15 },
        headcount: { value: 800 },
      },
    ],
  };

  const { container } = render(
    <CrystalBoxCard payload={threeFlows} host={{ saveView: (s) => void saved.push(planned(s)) }} />,
  );
  await click(presentation(container, "图表"));
  const editor = await openPlotEditor(container);
  await click(labelled(editor, "将「在职人数」设为折线"));
  await pressEscape();
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "combo",
  );

  // Switch to rank: shows 1 measure, saves only rank, preserves 3-layer combo in memory.
  await click(button(labelled(container, "图型"), "排行条"));
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "rank", measure: "hires" },
  });

  // Switch back to combo: all 3 measures and explicit line mark restored!
  await click(button(labelled(container, "图型"), "组合图"));
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "combo",
  );
  expect(measureOf(container)).toBe("全部指标");

  // Uncheck two measures leaving 1 with explicit line, then click 全部指标: explicit line preserved!
  const editor2 = await openPlotEditor(container);
  await click(button(editor2, "入职人数"));
  await click(button(editor2, "离职人数"));
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await click(button(editor2, "全部指标"));
  await pressEscape();
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "combo",
  );
});

test("对照折线 → 显示差值 → 分组对比，完好恢复为折线；全受保护卡片在完整态与瓦片态一致隐藏切换与复制", async () => {
  const comparedSingle: CrystalBoxPayload = {
    ...singleMeasureCategory,
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [headcountPair],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org A" },
          current_value: 1200,
          reference_value: 1100,
          diff: 100,
          pct_change: 100 / 1100,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org_name: "Org B" },
          current_value: 800,
          reference_value: 850,
          diff: -50,
          pct_change: -50 / 850,
        },
      ],
    },
  };
  const { container, unmount } = render(<CrystalBoxCard payload={comparedSingle} />);
  await click(button(labelled(container, "图型"), "折线图"));
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await click(button(container, "显示差值"));
  expect(button(container, "分组对比")).toBeTruthy();
  await click(button(container, "分组对比"));
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  unmount();

  const suppressedAll: CrystalBoxPayload = {
    ...singleMeasureCategory,
    rows: singleMeasureCategory.rows.map((r) => ({
      ...r,
      headcount: { value: null, suppressed: true },
    })),
  };
  const host: CardHost = { copyText: async () => true };
  const fullView = render(<CrystalBoxCard payload={suppressedAll} host={host} />);
  expect(fullView.container.querySelector('[aria-label="视图切换"]')).toBeNull();
  expect(fullView.container.querySelector('[aria-label="复制表格"]')).toBeNull();
  fullView.unmount();

  const tools = document.body.appendChild(document.createElement("div"));
  try {
    const tileView = render(
      <CrystalBoxCard payload={suppressedAll} variant="tile" tools={tools} host={host} />,
    );
    expect(tools.querySelector('[aria-label="视图切换"]')).toBeNull();
    expect(tools.querySelector('[aria-label="图型"]')).toBeNull();
    expect(tools.querySelector('[aria-label="复制表格"]')).toBeNull();
    tileView.unmount();
  } finally {
    tools.remove();
  }
});

test("P2-1 UI · 全受保护双指标表不显示表头选列绘图与弹层图型切换", () => {
  const suppressedDual: CrystalBoxPayload = {
    ...pointCard,
    rows: pointCard.rows.map((r) => ({
      ...r,
      headcount: { value: null, suppressed: true },
      leave_rate: { value: null, suppressed: true },
    })),
  };
  const { container, unmount } = render(<CrystalBoxCard payload={suppressedDual} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[aria-label="选择「在职人数」绘图"]')).toBeNull();
  expect(container.querySelector('[aria-label="选择「离职率」绘图"]')).toBeNull();
  expect(container.querySelector('[aria-label="视图切换"]')).toBeNull();
  unmount();

  const suppressedWithSavedPlot: CrystalBoxPayload = {
    ...suppressedDual,
    view_spec: {
      ...suppressedDual.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "series", layers: [{ measure: "headcount" }] },
      },
    },
  };
  const savedView = render(<CrystalBoxCard payload={suppressedWithSavedPlot} />);
  expect(savedView.container.querySelector('[aria-label="图型"]')).toBeNull();
  expect(savedView.container.querySelector('[aria-label="视图切换"]')).toBeNull();
  savedView.unmount();
});

test("P2-2 UI · 默认双轴 bar + point 识别为组合图，切排行 → 柱状 → 组合图完整恢复", async () => {
  const { container } = render(<CrystalBoxCard payload={pointCard} />);
  await click(presentation(container, "图表"));
  const formAttr = () =>
    container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form");
  expect(formAttr()).toBe("combo");
  expect(button(labelled(container, "图型"), "组合图").getAttribute("aria-pressed")).toBe("true");

  await click(button(labelled(container, "图型"), "排行条"));
  expect(button(labelled(container, "图型"), "排行条").getAttribute("aria-pressed")).toBe("true");

  await click(button(labelled(container, "图型"), "柱状图"));
  expect(formAttr()).toBe("bar");
  expect(button(labelled(container, "图型"), "柱状图").getAttribute("aria-pressed")).toBe("true");

  await click(button(labelled(container, "图型"), "组合图"));
  expect(formAttr()).toBe("combo");
  expect(button(labelled(container, "图型"), "组合图").getAttribute("aria-pressed")).toBe("true");
});

test("P1-1 & P1-3 & P1-5 UI · 预设折线进差值恢复、表头绘图不复活旧折线、表格保存不带 plot", async () => {
  const saved: (ViewPresentation | undefined)[] = [];
  const presetDualLine: CrystalBoxPayload = {
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
      },
    },
  };
  const { container } = render(
    <CrystalBoxCard
      payload={presetDualLine}
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  await click(presentation(container, "表格"));
  await click(labelled(container, "选择「离职率」绘图"));
  await click(button(container, "绘图"));
  const editor = await openPlotEditor(container);
  await click(button(editor, "全部指标"));
  await click(labelled(editor, "将「离职率」设为柱状"));
  await pressEscape();

  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "bar",
  );
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate", mark: "bar" }],
    },
  });

  await click(presentation(container, "表格"));
  await click(button(container, "存为视图"));
  expect(saved.at(-1)).toEqual({ default_view: "table" });
});

test("P2-1 & P2-3 UI · 全受保护显式双层图隐藏逐层柱线编辑；触屏二维矩阵菜单单选互斥且无重复透视表", async () => {
  // P2-1: 全受保护显式双层 series，无论完整卡还是瓦片均不暴露可点击的逐层柱/线切换
  const suppressedSeries: CrystalBoxPayload = {
    ...pointCard,
    rows: pointCard.rows.map((r) => ({
      ...r,
      headcount: { value: null, suppressed: true },
      leave_rate: { value: null, suppressed: true },
    })),
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: {
          kind: "series",
          layers: [{ measure: "headcount" }, { measure: "leave_rate" }],
        },
      },
    },
  };
  const fullSup = render(<CrystalBoxCard payload={suppressedSeries} />);
  expect(stage(fullSup.container)).toBe("table");
  expect(fullSup.container.querySelector('[aria-label*="切换指标"]')).toBeNull();
  expect(fullSup.container.querySelector('[aria-label*="设为柱状"]')).toBeNull();
  expect(fullSup.container.querySelector('[aria-label*="设为折线"]')).toBeNull();
  fullSup.unmount();

  const tileTools = document.body.appendChild(document.createElement("div"));
  try {
    const tileSup = render(
      <CrystalBoxCard payload={suppressedSeries} variant="tile" tools={tileTools} />,
    );
    expect(tileSup.container.querySelector('[aria-label*="切换指标"]')).toBeNull();
    expect(tileTools.querySelector('[aria-label="显示方式"]')).toBeNull();
    tileSup.unmount();
  } finally {
    tileTools.remove();
  }

  // P2-3: 二维交叉矩阵触屏瓦片菜单只有一个「透视表」且全局恰有一项 aria-checked="true"
  const crossMatrix: CrystalBoxPayload = {
    ...pointCard,
    columns: [
      {
        key: "org_name",
        title: "组织",
        role: "dimension",
        scalar: "string",
        suppressible: false,
      },
      {
        key: "level",
        title: "职级",
        role: "dimension",
        scalar: "string",
        suppressible: false,
      },
      pointCard.columns[1]!,
      pointCard.columns[2]!,
    ],
    rows: [
      {
        org_name: { value: "研发" },
        level: { value: "P5" },
        headcount: { value: 10 },
        leave_rate: { value: 0.05 },
      },
      {
        org_name: { value: "研发" },
        level: { value: "P6" },
        headcount: { value: 20 },
        leave_rate: { value: 0.04 },
      },
      {
        org_name: { value: "运营" },
        level: { value: "P5" },
        headcount: { value: 15 },
        leave_rate: { value: 0.06 },
      },
      {
        org_name: { value: "运营" },
        level: { value: "P6" },
        headcount: { value: 25 },
        leave_rate: { value: 0.03 },
      },
    ],
    view_spec: {
      ...pointCard.view_spec,
      presentation: {
        default_view: "chart",
        plot: { kind: "matrix", measure: "headcount" },
      },
    },
  };
  const matrixTools = document.body.appendChild(document.createElement("div"));
  try {
    const view = render(
      <CrystalBoxCard payload={crossMatrix} variant="tile" tools={matrixTools} />,
    );
    expect(stage(view.container)).toBe("matrix");
    const menu = await openMenu(matrixTools, "显示方式");
    const radios = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    const labels = radios.map((el) => el.textContent);
    const checked = radios.filter((el) => el.getAttribute("aria-checked") === "true");
    expect(labels.filter((l) => l === "透视表")).toHaveLength(1);
    expect(checked.map((el) => el.textContent)).toEqual(["透视表"]);

    // 切到表格再展开菜单：依然恰有一项选中，且可直接一键点「折线图」进折线图
    await click(radios.find((el) => el.textContent === "表格")!);
    expect(stage(view.container)).toBe("table");
    const menu2 = await openMenu(matrixTools, "显示方式");
    const radios2 = Array.from(menu2.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    expect(
      radios2
        .filter((el) => el.getAttribute("aria-checked") === "true")
        .map((el) => el.textContent),
    ).toEqual(["表格"]);
    await click(radios2.find((el) => el.textContent === "折线图")!);
    expect(stage(view.container)).toBe("chart");
    expect(
      view.container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form"),
    ).toBe("line");
    view.unmount();
  } finally {
    matrixTools.remove();
  }

  // 二维交叉矩阵打开 PlotEditor 时也应暴露「全部指标」（交互能力不依赖 compiled）
  const fullMatrix = render(<CrystalBoxCard payload={crossMatrix} />);
  const editor = await openPlotEditor(fullMatrix.container);
  expect(button(editor, "全部指标")).toBeTruthy();
  await click(button(editor, "全部指标"));
  await pressEscape();
  expect(stage(fullMatrix.container)).toBe("chart");
  expect(measureOf(fullMatrix.container)).toBe("全部指标");
  fullMatrix.unmount();
});

test("触屏瓦片在 39 组自动差值排行下从表格直选排行条与先点图表再点排行条等价", async () => {
  const rows = Array.from({ length: 39 }, (_, i) => ({
    org_name: { value: `年龄 ${20 + i}` },
    headcount: { value: 100 + i },
  }));
  const deltas = Array.from({ length: 39 }, (_, i) => ({
    measure_key: "headcount",
    measure_title: "在职人数",
    quantity: "stock" as const,
    key_values: { org_name: `年龄 ${20 + i}` },
    current_value: 100 + i,
    reference_value: 95 + i,
    diff: 5,
    pct_change: 5 / (95 + i),
  }));
  const autoDeltaTile: CrystalBoxPayload = {
    ...pointCard,
    columns: [pointCard.columns[0]!, pointCard.columns[1]!],
    rows,
    view_spec: { ...pointCard.view_spec, presentation: undefined },
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref_39",
      reference_row_count: 39,
      suppressed_delta_count: 0,
      measure_pairs: [
        {
          current: { key: "headcount", title: "在职人数" },
          reference: { key: "headcount", title: "在职人数" },
        },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas,
    },
  };
  const saved: (ViewPresentation | undefined)[] = [];
  const view = render(
    <CrystalBoxCard
      payload={autoDeltaTile}
      variant="tile"
      host={{ saveView: (s) => void saved.push(planned(s)) }}
    />,
  );
  expect(stage(view.container)).toBe("chart");
  // 触屏菜单：表格 → 直选排行条，仍保持自动差值（分组对比按钮仍在）
  const m1 = await openMenu(view.container, "显示方式");
  await click(
    Array.from(m1.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find(
      (el) => el.textContent === "表格",
    )!,
  );
  expect(stage(view.container)).toBe("table");
  const m2 = await openMenu(view.container, "显示方式");
  await click(
    Array.from(m2.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find(
      (el) => el.textContent === "排行条",
    )!,
  );
  expect(stage(view.container)).toBe("chart");
  const m3 = await openMenu(view.container, "显示方式");
  expect(
    Array.from(m3.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
      .filter((el) => el.getAttribute("aria-checked") === "true")
      .map((el) => el.textContent),
  ).toEqual(["排行条"]);
  expect(
    Array.from(m3.querySelectorAll<HTMLElement>('[role="menuitem"]')).some(
      (el) => el.textContent === "分组对比",
    ),
  ).toBe(true);
});
