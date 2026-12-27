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
import { viewOption } from "../src/components/ViewSwitch.tsx";
import {
  asChart,
  asTable,
  wide,
  type as enter,
  base,
  button,
  click,
  headcountPair,
  labelled,
  measureOf,
  choose,
  openMenu,
  openPlotEditor,
  pointCard,
  displayOffers,
  presentation,
  pressEscape,
  popup,
  popupOpen,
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

  await presentation(container, "图表");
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

  await choose(container, "存为视图");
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

  await presentation(container, "表格");
  expect(stage(container)).toBe("table");
  expect(container.querySelectorAll("thead th")).toHaveLength(7);

  await presentation(container, "图表");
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
  expect(container.querySelector('[data-slot="chart-readings"]')).not.toBeNull();
  expect(labelled(container, "显示方式").textContent).toBe("柱状图");
  await presentation(container, "折线图");

  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  expect(labelled(container, "显示方式").textContent).toBe("折线图");
  // Clicking the already active form is strictly idempotent.
  await presentation(container, "折线图");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  expect(labelled(container, "显示方式").textContent).toBe("折线图");
  await choose(container, "存为视图");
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
  expect(labelled(container, "显示方式").textContent).not.toContain("坐标图");
  expect(labelled(container, "显示方式").textContent).toBe("排行条");

  await presentation(container, "柱状图");
  expect(labelled(container, "显示方式").textContent).toBe("柱状图");
  await choose(container, "存为视图");
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "headcount", mark: "bar" }] },
  });

  await presentation(container, "折线图");
  expect(labelled(container, "显示方式").textContent).toBe("折线图");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await choose(container, "存为视图");
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
  });

  await presentation(container, "排行条");
  expect(labelled(container, "显示方式").textContent).toBe("排行条");
  await choose(container, "存为视图");
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "rank", measure: "headcount" },
  });
});

async function openTablePicker(container: ParentNode) {
  await click(labelled(container, "选择指标绘图"));
  return popup("选择指标绘图");
}

test("表格从空选开始，限制第三种量纲，确认后切图并在返回全表后恢复组合", async () => {
  const { container } = render(<CrystalBoxCard payload={wideSixMeasures} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector("thead [aria-pressed]")).toBeNull();
  const picker = await openTablePicker(container);
  const confirm = button(picker, "绘图");
  expect(confirm.disabled).toBe(true);
  await click(button(picker, "入职人数"));
  expect(confirm.disabled).toBe(false);
  await click(button(picker, "入职人数"));
  expect(confirm.disabled).toBe(true);
  await click(button(picker, "入职人数"));
  await click(button(picker, "在职人数"));
  expect(button(picker, "离职率").disabled).toBe(true);
  expect(picker.textContent).toContain("一张图最多两种量纲");
  await click(confirm);
  expect(popupOpen("选择指标绘图")).toBe(false);
  expect(stage(container)).toBe("chart");
  expect(measureOf(container)).toBe("已绘制 2/6 项");
  await presentation(container, "表格");
  expect(container.querySelectorAll("thead th")).toHaveLength(7);
  await presentation(container, "图表");
  expect(measureOf(container)).toBe("已绘制 2/6 项");
});

test("数据不足的选区保留在浮层并提示原因，改选后可绘图，取消后清空草稿", async () => {
  const payload = {
    ...wideSixMeasures,
    rows: wideSixMeasures.rows.map((row) => ({ ...row, hires: { value: null } })),
  };
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const picker = await openTablePicker(container);
  await click(button(picker, "入职人数"));
  expect(button(picker, "绘图").disabled).toBe(true);
  expect(picker.querySelector('[role="status"]')?.textContent).toBeTruthy();
  expect(button(picker, "入职人数").getAttribute("aria-pressed")).toBe("true");
  await pressEscape();
  const again = await openTablePicker(container);
  expect(button(again, "入职人数").getAttribute("aria-pressed")).toBe("false");
  await click(button(again, "离职人数"));
  await click(button(again, "绘图"));
  expect(stage(container)).toBe("chart");
});

test("选列绘图预演可展开的分类窗口，一次确认展示全部并把焦点交给显示方式", async () => {
  const payload = asTable({
    ...wide,
    view_spec: { ...wide.view_spec, sort: [{ column: "org_name", direction: "asc" }] },
    rows: wide.rows.map((row, i) => ({ ...row, headcount: { value: i === 15 ? 42 : null } })),
  });
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const picker = await openTablePicker(container);
  await click(button(picker, "在职人数"));
  expect(picker.querySelector('[role="status"]')?.textContent).toContain("展开全部 16 项");
  const confirm = button(picker, "绘图");
  expect(confirm.disabled).toBe(false);
  confirm.focus();
  await click(confirm);
  expect(stage(container)).toBe("chart");
  expect(button(container, "收起为前 15 项")).toBeTruthy();
  expect(document.activeElement).toBe(labelled(container, "显示方式"));
});

test("降级长表只有图表指标入口，搜索与它同时可用且能清空", async () => {
  const payload = asChart(
    {
      ...wide,
      rows: wide.rows.map((row) => ({ ...row, headcount: { value: null } })),
    },
    "headcount",
  );
  const { container } = render(<CrystalBoxCard payload={payload} controls={false} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelectorAll('[aria-label^="切换指标"]')).toHaveLength(1);
  expect(container.querySelector('[aria-label="选择指标绘图"]')).toBeNull();
  const search = labelled(container, "筛选表内数据");
  enter(search, "分组 15");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  enter(search, "");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(16);
});

test("重算关闭绘图草稿和图层编辑，忙碌时两个入口都不能打开", async () => {
  const card = (busy: boolean) => <CrystalBoxCard payload={wideSixMeasures} host={{ busy }} />;
  const { container, rerender } = render(card(false));
  const picker = await openTablePicker(container);
  await click(button(picker, "入职人数"));
  expect(button(picker, "绘图").disabled).toBe(false);
  rerender(card(true));
  expect(popupOpen("选择指标绘图")).toBe(false);
  await click(labelled(container, "选择指标绘图"));
  expect(popupOpen("选择指标绘图")).toBe(false);
  rerender(card(false));
  expect(stage(container)).toBe("table");
  expect(button(await openTablePicker(container), "绘图").disabled).toBe(true);
  await pressEscape();
  await presentation(container, "图表");
  await openPlotEditor(container);
  rerender(card(true));
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="切换指标"]')!;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("紧凑瓦片不提供表格绘图浮层", () => {
  const { container } = render(<CrystalBoxCard variant="tile" payload={wideSixMeasures} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[aria-label="选择指标绘图"]')).toBeNull();
});

test("排行态勾选第 2 项切至多指标图", async () => {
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
  await choose(container, "存为视图");
  expect(rankSaved).toEqual([
    {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "headcount" }, { measure: "leave_rate" }] },
    },
  ]);
});

test("选满 4 项同量纲指标后第 5 项被禁用并提示上限", async () => {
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
  await presentation(container, "图表");
  const editor = await openPlotEditor(container);
  await click(button(editor, "指标2"));
  await click(button(editor, "指标3"));
  await click(button(editor, "指标4"));
  expect(button(editor, "指标5").hasAttribute("disabled")).toBe(true);
  expect(button(editor, "指标5").getAttribute("title")).toBe("最多同图 4 项指标");
  expect(editor.querySelector("[data-plot-limit]")?.textContent).toContain("最多同图 4 项指标");
});

test("透视矩阵保留热力读数，格内无额外操作", () => {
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
  expect(mat.container.querySelector("tbody")?.textContent).toContain("42");
  expect(mat.container.querySelector('td [aria-label*="定位"]')).toBeNull();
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
  await choose(container, "存为视图");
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

  await click(labelled(await openPlotEditor(container), "将「入职人数」设为柱状"));
  await pressEscape();
  await choose(container, "存为视图");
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

test("差值排行条只读且不暴露实名下钻", async () => {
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
  expect(
    editor
      .querySelector('[role="radiogroup"][aria-label="透视指标"]')
      ?.querySelectorAll('[role="radio"]'),
  ).toHaveLength(2);
  expect(button(editor, "在职人数").getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(button(editor, "在职人数"), { key: "ArrowDown" });
  expect(button(editor, "离职率").getAttribute("aria-checked")).toBe("true");
  expect(stage(container)).toBe("matrix");
  expect(container.querySelector('[data-chart-hint="undrawable"]')).toBeNull();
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

test("有序分类双轴图仅在 PlotEditor 中主轴与副轴（默认 point）均允许切换柱/线", async () => {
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

  expect(
    container.querySelector('[data-slot="chart-legend"] button[aria-label*="切换为"]'),
  ).toBeNull();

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
  await choose(container, "存为视图");
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate", mark: "line" }],
    },
  });

  await click(labelled(await openPlotEditor(container), "将「离职率」设为柱状"));
  await pressEscape();
  await choose(container, "存为视图");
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

  await choose(container, "存为视图");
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

  await presentation(container, "表格");
  expect(stage(container)).toBe("table");
  await choose(container, "存为视图");
  expect(saved.at(-1)).toEqual({ default_view: "table" });

  await presentation(container, "图表");
  expect(stage(container)).toBe("chart");
  expect(await displayOffers(container)).toContain("分组对比");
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

  await presentation(container, "柱状图");
  expect(stage(container)).toBe("chart");
  expect(await displayOffers(container)).toContain("显示差值");

  expect(await displayOffers(container)).toContain("透视表");
  await presentation(container, "透视表");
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
  await choose(tableView.container, "存为视图");
  expect(savedTable).toEqual([{ default_view: "table" }]);
  await presentation(tableView.container, "图表");
  expect(stage(tableView.container)).toBe("chart");
  expect(await displayOffers(tableView.container)).toContain("分组对比");
  tableView.unmount();

  const savedKpi: (ViewPresentation | undefined)[] = [];
  const kpiView = render(
    <CrystalBoxCard
      payload={makeCard("kpi")}
      host={{ saveView: (s) => void savedKpi.push(planned(s)) }}
    />,
  );
  expect(stage(kpiView.container)).toBe("kpi");
  await choose(kpiView.container, "存为视图");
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
  await presentation(full.container, "柱状图");
  expect(stage(full.container)).toBe("chart");
  await presentation(full.container, "排行条");
  expect(stage(full.container)).toBe("chart");
  await presentation(full.container, "透视表");
  expect(stage(full.container)).toBe("matrix");
  full.unmount();

  const tools = document.body.appendChild(document.createElement("div"));
  try {
    const tile = render(
      <CrystalBoxCard payload={multiMeasureMatrix} variant="tile" tools={tools} />,
    );
    expect(stage(tile.container)).toBe("matrix");
    await click(labelled(tools, "显示方式"));
    const menu = document.body.querySelector('[role="menu"]') as HTMLElement;
    await click(button(menu, "柱状图"));
    expect(stage(tile.container)).toBe("chart");
    await click(labelled(tools, "显示方式"));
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
      await click(labelled(tools, "显示方式"));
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
  await presentation(container, "图表");
  const editor = await openPlotEditor(container);
  await click(labelled(editor, "将「在职人数」设为折线"));
  await pressEscape();
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "combo",
  );

  // Switch to rank: shows 1 measure, saves only rank, preserves 3-layer combo in memory.
  await presentation(container, "排行条");
  await choose(container, "存为视图");
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: { kind: "rank", measure: "hires" },
  });

  // Switch back to combo: all 3 measures and explicit line mark restored!
  await presentation(container, "组合图");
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
  await presentation(container, "折线图");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await presentation(container, "显示差值");
  expect(await displayOffers(container)).toContain("分组对比");
  await presentation(container, "分组对比");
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
  expect(fullView.container.querySelector('[aria-label="显示方式"]')).toBeNull();
  expect(fullView.container.querySelector('[aria-label="复制表格"]')).toBeNull();
  fullView.unmount();

  const tools = document.body.appendChild(document.createElement("div"));
  try {
    const tileView = render(
      <CrystalBoxCard payload={suppressedAll} variant="tile" tools={tools} host={host} />,
    );
    expect(tools.querySelector('[aria-label="显示方式"]')).toBeNull();
    expect(tools.querySelector('[aria-label="图型"]')).toBeNull();
    expect(tools.querySelector('[aria-label="复制表格"]')).toBeNull();
    tileView.unmount();
  } finally {
    tools.remove();
  }
});

test("P2-1 UI · 全受保护双指标表不显示表格绘图入口与弹层图型切换", () => {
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
  expect(container.querySelector('[aria-label="选择指标绘图"]')).toBeNull();
  expect(container.querySelector('[aria-label="显示方式"]')).toBeNull();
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
  expect(savedView.container.querySelector('[aria-label="显示方式"]')).toBeNull();
  savedView.unmount();
});

test("P2-2 UI · 默认双轴 bar + point 识别为组合图，切排行 → 柱状 → 组合图完整恢复", async () => {
  const { container } = render(<CrystalBoxCard payload={pointCard} />);
  await presentation(container, "图表");
  const formAttr = () =>
    container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form");
  expect(formAttr()).toBe("combo");
  expect(labelled(container, "显示方式").textContent).toBe("组合图");

  await presentation(container, "排行条");
  expect(labelled(container, "显示方式").textContent).toBe("排行条");

  await presentation(container, "柱状图");
  expect(formAttr()).toBe("bar");
  expect(labelled(container, "显示方式").textContent).toBe("柱状图");

  await presentation(container, "组合图");
  expect(formAttr()).toBe("combo");
  expect(labelled(container, "显示方式").textContent).toBe("组合图");
});

test("P1-1 & P1-3 & P1-5 UI · 预设折线进差值恢复、表格绘图不复活旧折线、表格保存不带 plot", async () => {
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
  await presentation(container, "表格");
  const picker = await openTablePicker(container);
  await click(button(picker, "离职率"));
  await click(button(picker, "绘图"));
  const editor = await openPlotEditor(container);
  await click(button(editor, "全部指标"));
  await click(labelled(editor, "将「离职率」设为柱状"));
  await pressEscape();

  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "bar",
  );
  await choose(container, "存为视图");
  expect(saved.at(-1)).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate", mark: "bar" }],
    },
  });

  await presentation(container, "表格");
  await choose(container, "存为视图");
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
