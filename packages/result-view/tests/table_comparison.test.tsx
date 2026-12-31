// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import { render } from "./_dom.ts";
import type { QueryComparison, QueryComparisonDelta } from "@pa/kernel/protocol";
import {
  asChart,
  openMenu,
  popup,
  button,
  exact,
  asTable,
  base,
  choose,
  click,
  labelled,
  type as enter,
  pointCard,
  headcountPair,
  ratePair,
} from "./_card.ts";
import { ReadingCard } from "../src/components/ReadingCard.tsx";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";

const count: QueryComparisonDelta = {
  key_values: { org_name: "Org A" },
  measure_key: "headcount",
  measure_title: "在职人数",
  quantity: "stock",
  current_value: 1200,
  reference_value: 1195,
  diff: 5,
  pct_change: 5 / 1195,
};
const comparison: QueryComparison = {
  kind: "mom",
  current_label: "2026-11",
  reference_label: "2026-10",
  comparable: true,
  measure_pairs: [headcountPair, ratePair],
  formula: "current - reference",
  reference_row_count: 2,
  suppressed_delta_count: 0,
  deltas: [
    {
      ...count,
      measure_key: "leave_rate",
      measure_title: "离职率",
      quantity: "rate",
      current_value: 0.042,
      reference_value: 0.05,
      diff: -0.008,
      pct_change: -0.16,
    },
    count,
    {
      ...count,
      key_values: { org_name: "Org B" },
      current_value: 800,
      reference_value: 800,
      diff: 0,
      pct_change: 0,
    },
  ],
  unpaired_value_count: 1,
  overall_delta: [
    {
      ...count,
      key_values: {},
      current_value: 1999,
      reference_value: 1996,
      diff: 3,
      pct_change: 3 / 1996,
    },
  ],
};

test("表格逐列配对，零差值和未对比可区分，整体取内核重算值", () => {
  const payload = asTable({
    ...pointCard,
    comparison,
    overall_row: { headcount: { value: 1999 } },
  });
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const table = container.querySelector('[data-stage="table"] table')!;
  expect(table.querySelector("thead")?.textContent).toContain("2026年10月");
  const rows = Array.from(table.querySelectorAll("tbody tr"));
  const row = (org: string) => rows.find((tr) => tr.textContent?.includes(org))!;
  expect(row("Org A").querySelector("td:nth-child(4) [data-delta]")?.textContent).toContain("+5");
  const rate = row("Org A").querySelector("td:last-child [data-delta]")!;
  expect(rate.textContent).toContain("−0.8 个百分点");
  expect(rate.textContent).not.toContain("−16%");
  expect(row("Org B").querySelector("td:nth-child(4) [data-delta]")?.textContent).toBe("0");
  expect(row("Org B").querySelector("td:last-child")?.textContent).toContain("未对比");
  expect(table.querySelector("tfoot")?.textContent).toContain("+3");
});

test("表格按显示尺度对齐小数，复制按同一尺度带表头，明细中的差值沿用该单位", async () => {
  const measure = {
    ...pointCard.columns[1]!,
    key: "books",
    title: "藏书量",
    value_unit: { symbol: "册", scale: "万" },
  } as const;
  const name = { key: measure.key, title: measure.title };
  const payload = asTable({
    ...pointCard,
    columns: [pointCard.columns[0]!, measure],
    rows: [
      { org_name: { value: "Org A" }, books: { value: 32500 } },
      { org_name: { value: "Org B" }, books: { value: 30000 } },
    ],
    comparison: {
      ...comparison,
      measure_pairs: [{ current: name, reference: name }],
      deltas: [
        {
          ...count,
          measure_key: measure.key,
          measure_title: measure.title,
          value_unit: measure.value_unit,
          current_value: 32500,
          reference_value: 30000,
          diff: 2500,
          pct_change: 2500 / 30000,
        },
      ],
      overall_delta: undefined,
    },
  });
  const written: string[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={payload}
      host={{ copyText: async (text) => written.push(text) > 0 }}
    />,
  );
  const table = container.querySelector('[data-stage="table"]')!;
  expect(table.querySelector("thead")?.textContent).toContain("藏书量（万册）");
  expect(table.querySelector("tbody")?.textContent).toContain("3.00");
  expect(table.querySelector("tbody")?.textContent).toContain("+0.25");
  const change = table.querySelector("[data-change]");
  expect(change?.textContent).toBe("+8.3%");
  expect(change?.className).toContain("text-chart-positive");
  expect(container.querySelector('[aria-label="筛选表内数据"]')).toBeNull();
  await choose(container, "复制表格");
  expect(written).toEqual([
    "组织\t藏书量（2026年10月）（万册）\t藏书量（2026年11月）（万册）\t藏书量 差值（万册）\t藏书量 变化率\nOrg A\t3\t3.25\t+0.25\t+8.3%\nOrg B\t—\t3\t未对比\t—",
  ]);
  expect(container.querySelector("[data-comparison] table")).toBeNull();
});

test("单指标标题省略时，排行与指标卡仍展示单位，按人平均的数值不转为百分比", () => {
  const measure = {
    ...pointCard.columns[2]!,
    key: "books",
    title: "人均借阅量",
    value_unit: { symbol: "册/人" },
  };
  const payload = {
    ...pointCard,
    title: measure.title,
    columns: [pointCard.columns[0]!, measure],
    rows: [
      { org_name: { value: "Org A" }, books: { value: 4.5 } },
      { org_name: { value: "Org B" }, books: { value: 3 } },
    ],
  };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  expect(container.querySelector('[aria-label="查询控件"]')?.textContent).toContain("单位 册/人");
  expect(container.querySelector('[data-stage="chart"]')?.textContent).toContain("4.5");
  rerender(
    <CrystalBoxCard
      payload={{ ...payload, columns: [measure], rows: [{ books: { value: 4.5 } }] }}
    />,
  );
  const kpi = container.querySelector('[data-stage="kpi"]')!;
  expect(kpi.textContent).toContain("4.5册/人");
  expect(kpi.textContent).not.toContain("%");
});

test("只有一列配对时，明细点名该指标，未配对列只在表头说明一次", () => {
  const payload = asTable({
    ...pointCard,
    comparison: {
      ...comparison,
      kind: "run",
      measure_pairs: [headcountPair],
      unpaired_measures: { current: ["离职率"], reference: ["入职人数"] },
      deltas: comparison.deltas.filter((d) => d.measure_key === "headcount"),
      unpaired_value_count: undefined,
    },
  });
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const table = container.querySelector('[data-stage="table"]')!;
  expect(table.querySelector("thead tr:last-child th:last-child")?.textContent).toContain("未配对");
  expect(table.querySelector("tbody")?.textContent).not.toContain("未对比");
  const panel = container.querySelector('[data-comparison="run"]')!;
  expect(panel.querySelector("table")).toBeNull();
  expect(panel.querySelector("[data-comparison-gaps]")?.textContent).toContain("离职率");
});

test("对照只落在同组同一期的可见数值旁，不可比时只保留原因", () => {
  const payload = asTable({
    ...base,
    comparison: {
      ...comparison,
      current_label: "2026-09..2026-10",
      reference_label: "2026-08..2026-09",
      point_pairs: [
        { current_label: "2026-09", reference_label: "2026-08" },
        { current_label: "2026-10", reference_label: "2026-09" },
      ],
      deltas: [
        { ...count, clock_label: "2026-09", reference_clock_label: "2026-08" },
        { ...count, clock_label: "2026-10", key_values: { org_name: "Org B" }, diff: 998 },
      ],
    },
  });
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  const body = container.querySelector('[data-stage="table"] tbody')!;
  expect(body.textContent).toContain("2026年8月");
  expect(body.textContent).toContain("+5");
  expect(body.textContent).not.toContain("998");
  expect(body.querySelectorAll("[data-suppressed]").length).toBeGreaterThanOrEqual(2);
  rerender(
    <CrystalBoxCard
      payload={{
        ...payload,
        comparison: {
          ...comparison,
          comparable: false,
          deltas: [],
          overall_delta: [],
          note: "维度不同",
          structurally_incompatible: true,
        },
      }}
    />,
  );
  expect(container.querySelector('[data-stage="table"] caption')).toBeNull();
  expect(container.querySelector('[data-stage="table"]')?.textContent).not.toContain("未对比");
  expect(container.textContent).toContain("维度不同");
});

test("两侧同键但年份不同，表头、对照样本和没有差值的明细各自保留年份", () => {
  const current = { key: "headcount", title: "留存人数（入职年份 2024）" };
  const reference = { key: "headcount", title: "留存人数（入职年份 2025）" };
  const compared: QueryComparison = {
    ...comparison,
    kind: "run",
    current_label: "当前",
    reference_label: "对照",
    measure_pairs: [{ current, reference }],
    unpaired_measures: { current: ["离职率"], reference: [] },
    reference_exclusions: [
      {
        kind: "censored",
        columns: ["headcount"],
        amount: 12,
        unit: "month",
        k: 0,
        excluded: [{ clock_label: "2026-11", count: 36 }],
      },
    ],
    deltas: [count],
    overall_delta: undefined,
  };
  const payload = asTable({ ...pointCard, comparison: compared });
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  const heading = container.querySelector("thead")!.textContent;
  expect(heading).toContain(current.title);
  expect(heading).toContain(`对照 · ${reference.title}`);
  expect(heading).toContain("未配对");
  const note = container.querySelector('[data-governance="reference-censored"]')!.textContent;
  expect(note).toContain(reference.title);
  expect(note).not.toContain(current.title);
  expect(note).toContain("36 条");
  rerender(
    <CrystalBoxCard
      payload={{
        ...payload,
        comparison: { ...compared, comparable: false, deltas: [], note: "数值为空" },
      }}
    />,
  );
  const detail = container.querySelector('[data-comparison="run"]')!.textContent;
  expect(container.querySelector("thead")!.textContent).toContain(reference.title);
  expect(detail).toContain("数值为空");
});

test("同名对照列的参数在图例和指标卡各显示一次", () => {
  const current = { key: "headcount", title: "留存人数（入职年份 2024）" };
  const reference = { key: "headcount", title: "留存人数（入职年份 2025）" };
  const compared: QueryComparison = {
    ...comparison,
    kind: "run",
    current_label: "入职年份=2024",
    reference_label: "入职年份=2025",
    labels_by_measure: true,
    measure_pairs: [{ current, reference }],
    deltas: [count],
    overall_delta: undefined,
  };
  const payload = { ...pointCard, comparison: compared, columns: pointCard.columns.slice(0, 2) };
  const { container, rerender } = render(<CrystalBoxCard payload={asChart(payload)} />);
  const legend = container.querySelector('[data-legend="reference"]')!.textContent;
  expect(legend).toContain(reference.title);
  expect(legend?.match(/2025/g)).toHaveLength(1);
  rerender(
    <CrystalBoxCard
      payload={{
        ...payload,
        run_id: "as_kpi",
        columns: payload.columns.slice(1),
        rows: [{ headcount: { value: 1200 } }],
        comparison: { ...compared, deltas: [{ ...count, key_values: {} }] },
      }}
    />,
  );
  const kpi = container.querySelector('[data-stage="kpi"]')!.textContent;
  expect(kpi).toContain(current.title);
  expect(kpi).toContain(reference.title);
  expect(kpi?.match(/2025/g)).toHaveLength(1);
});

test("对照列和差值列可排序，搜索后只复制匹配行及完整表头", async () => {
  const payload = asTable({
    ...pointCard,
    rows: [
      ...pointCard.rows,
      ...Array.from({ length: 14 }, (_, i) => ({
        org_name: { value: `组${i}` },
        headcount: { value: i },
        leave_rate: { value: null },
      })),
    ],
    comparison: { ...comparison, overall_delta: undefined },
  });
  const copied: string[] = [];
  const { container } = render(
    <CrystalBoxCard payload={payload} host={{ copyText: async (text) => copied.push(text) > 0 }} />,
  );
  const table = container.querySelector('[data-stage="table"] table')!;
  const delta = labelled(table, "按「在职人数 差值」排序当前结果");
  expect(delta.textContent).toBe("差值");
  expect(delta.closest("th")?.querySelectorAll("button")).toHaveLength(1);
  await click(delta);
  expect(table.querySelector("tbody tr")?.textContent).toContain("Org A");
  await click(delta);
  expect(table.querySelector("tbody tr")?.textContent).toContain("Org B");
  await click(labelled(table, "按「在职人数 2026年10月」排序当前结果"));
  expect(table.querySelector("tbody tr")?.textContent).toContain("Org A");
  enter(labelled(container, "筛选表内数据"), "+5");
  expect(table.querySelectorAll("tbody tr")).toHaveLength(1);
  await choose(container, "复制匹配行");
  expect(copied[0]).toContain("Org A");
  expect(copied[0]).not.toContain("Org B");
  expect(copied[0]!.split("\n")[0]!.split("\t")).toHaveLength(8);
});

test("单指标对照从表格绘图时单选替换，确认后只绘制所选项", async () => {
  const { container } = render(<CrystalBoxCard payload={asTable({ ...pointCard, comparison })} />);
  await click(button(await openMenu(container, "显示方式"), "选择指标绘图"));
  const picker = popup("选择指标绘图");
  expect(labelled(picker, "绘制指标").querySelectorAll('[role="radio"]')).toHaveLength(2);
  await click(button(picker, "在职人数"));
  await click(button(picker, "离职率"));
  expect(button(picker, "在职人数").getAttribute("aria-checked")).toBe("false");
  expect(button(picker, "离职率").getAttribute("aria-checked")).toBe("true");
  await click(exact(picker, "绘图"));
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();
  expect(labelled(container, "切换指标，当前为离职率")).toBeTruthy();
});

test("对照值、差值和变化率排序只跨同源重算保留，当期排序独立于对照", async () => {
  const card = (run_id: string, unit_id: string) => (
    <CrystalBoxCard
      payload={asTable({
        ...pointCard,
        run_id,
        comparison: {
          ...comparison,
          kind: "peer",
          slice: { metrics: [{ unit_id, as: "headcount" }] },
        },
      })}
    />
  );
  for (const label of ["2026年10月", "差值", "变化率", "2026年11月"]) {
    const { container, rerender, unmount } = render(card("a", "planned"));
    await click(labelled(container, `按「在职人数 ${label}」排序当前结果`));
    const sorted = () => container.querySelector('[data-sort="chosen"]');
    rerender(card("b", "planned"));
    expect(sorted()).not.toBeNull();
    rerender(card("c", "target"));
    expect(!!sorted()).toBe(label === "2026年11月");
    unmount();
  }
});

test("当期有行但全空时直接读对照分组，完整卡与瓦片复制一致且无图型入口", async () => {
  const payload = {
    ...pointCard,
    view_spec: { ...pointCard.view_spec, presentation: { default_view: "kpi" as const } },
    rows: [
      { org_name: { value: "Org A" }, headcount: { value: null }, leave_rate: { value: null } },
    ],
    comparison: {
      ...comparison,
      comparable: false,
      deltas: [],
      overall_delta: undefined,
      reference_only: [{ org_name: { value: "Org C" }, headcount: { value: 42 } }],
    },
  };
  const copied: string[] = [];
  let exported = false;
  const host = {
    copyText: async (text: string) => copied.push(text) > 0,
    exportCsv: () => {
      exported = true;
    },
  };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} host={host} />);
  expect(container.querySelector("tbody")?.textContent).toContain("Org C");
  expect(container.querySelector('[aria-label="显示方式"]')).toBeNull();
  await choose(container, "导出 CSV");
  expect(exported).toBe(true);
  await choose(container, "复制表格");
  expect(copied[0]).toContain("42");
  rerender(<ReadingCard payload={payload} host={host} frame="compact" />);
  expect(container.querySelector('[aria-label="显示方式"]')).toBeNull();
  await click(labelled(container, "复制表格"));
  expect(copied[1]).toBe(copied[0]!);
});

test("只有对照侧有行时仍展示分组与原值并允许导出", async () => {
  const payload = asTable({
    ...pointCard,
    rows: [],
    comparison: {
      ...comparison,
      comparable: false,
      deltas: [],
      overall_delta: undefined,
      reference_only: [{ org_name: { value: "Org C" }, headcount: { value: 42 } }],
    },
  });
  let exported = false;
  const { container } = render(
    <CrystalBoxCard
      payload={payload}
      host={{
        exportCsv: () => {
          exported = true;
        },
      }}
    />,
  );
  await choose(container, "导出 CSV");
  expect(exported).toBe(true);
  const row = container.querySelector('[data-stage="table"] tbody tr');
  expect(row?.textContent).toContain("Org C");
  expect(row?.textContent).toContain("42");
  expect(row?.textContent).toContain("未对比");
});

test("对比主表把编码放到名称后，窄瓦片省略编码", () => {
  const dimension = pointCard.columns[0]!;
  const payload = asTable({
    ...pointCard,
    comparison,
    columns: [
      { ...dimension, key: "department_id", title: "编码" },
      { ...dimension, key: "department_name", title: "部门" },
      pointCard.columns[1]!,
    ],
    rows: ["研发", "财务"].map((name, i) => ({
      department_id: { value: `D0${i}` },
      department_name: { value: name },
      headcount: { value: i + 10 },
    })),
  });
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  const labels = () =>
    Array.from(container.querySelectorAll("thead tr:last-child th"), (h) => h.textContent);
  expect(labels().slice(0, 2)).toEqual(["部门", "编码"]);
  rerender(<ReadingCard payload={payload} frame="standard" />);
  expect(labels()[0]).toBe("部门");
  expect(labels()).not.toContain("编码");
});

test("复制普通表和对比表都保留可见的整体行", async () => {
  for (const compare of [undefined, comparison]) {
    const payload = asTable({
      ...pointCard,
      comparison: compare,
      overall_row: { headcount: { value: 1999 } },
    });
    const written: string[] = [];
    const { container, unmount } = render(
      <CrystalBoxCard
        payload={payload}
        host={{ copyText: async (text) => written.push(text) > 0 }}
      />,
    );
    expect(container.querySelector("tfoot")?.textContent).toContain("整体");
    await choose(container, "复制表格");
    expect(written[0]?.split("\n").at(-1)).toMatch(/^整体.*1,999/);
    unmount();
  }
});

test("对比表只对可下钻的当前列和当前整体行开放明细下钻，对照/差值列与仅对照行不可下钻", async () => {
  const columns = pointCard.columns.map(({ drilldown: _, ...column }) =>
    column.key === "headcount"
      ? {
          ...column,
          drilldown: {
            kind: "people" as const,
            dimensions: ["org_name"],
            overall: "records" as const,
          },
        }
      : column,
  );
  const compared: QueryComparison = {
    ...comparison,
    reference_only: [{ org_name: { value: "Org C" }, headcount: { value: 42 } }],
    reference_overall: { headcount: { value: 1996 } },
  };
  const payload = asTable({
    ...pointCard,
    columns,
    comparison: compared,
    overall_row: { headcount: { value: 1999 }, leave_rate: { value: 0.04 } },
  });
  const drilled: unknown[] = [];
  const { container, rerender } = render(
    <CrystalBoxCard payload={payload} host={{ drilldown: (cell) => drilled.push(cell) }} />,
  );
  const bodyButtons = Array.from(
    container.querySelectorAll('[data-stage="table"] tbody [data-drilldown-cell="true"]'),
  );
  expect(bodyButtons.map((button) => button.textContent)).toEqual(["1,200", "800"]);
  const overallButtons = Array.from(
    container.querySelectorAll('[data-stage="table"] tfoot [data-drilldown-cell="true"]'),
  );
  expect(overallButtons.map((button) => button.textContent)).toEqual(["1,999"]);
  expect(bodyButtons[0]!.getAttribute("title")).toContain("人员名单");
  expect(overallButtons[0]!.getAttribute("title")).toContain("构成记录");
  const cell = bodyButtons[0]!.closest("td")!;
  expect(cell.querySelectorAll("button")).toHaveLength(1);
  expect(container.querySelector('tbody [aria-label*="定位"]')).toBeNull();
  await click(cell);
  expect(cell.hasAttribute("data-highlighted")).toBe(false);
  expect(drilled).toEqual([]);
  await click(bodyButtons[0] as HTMLElement);
  await click(overallButtons[0] as HTMLElement);
  expect(drilled).toEqual([
    { measure: "headcount", row: 0 },
    { measure: "headcount", row: "overall" },
  ]);

  rerender(
    <CrystalBoxCard
      payload={{ ...payload, overall_row: undefined }}
      host={{ drilldown: (cell) => drilled.push(cell) }}
    />,
  );
  expect(container.querySelector('[data-stage="table"] tfoot')?.textContent).toContain("1,996");
  expect(
    container.querySelectorAll('[data-stage="table"] tfoot [data-drilldown-cell="true"]'),
  ).toHaveLength(0);
});
