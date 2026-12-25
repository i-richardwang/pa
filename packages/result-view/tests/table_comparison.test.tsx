import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "./_dom.ts";
import type { QueryComparison, QueryComparisonDelta } from "@pa/kernel/protocol";
import { asChart, asTable, base, choose, pointCard, headcountPair, ratePair } from "./_card.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";

afterEach(cleanup);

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
  expect(table.querySelector("caption")?.textContent).toContain("2026年10月");
  const rows = Array.from(table.querySelectorAll("tbody tr"));
  const row = (org: string) => rows.find((tr) => tr.textContent?.includes(org))!;
  expect(row("Org A").querySelector("td:nth-child(2) [title]")?.textContent).toContain("+5");
  const rate = row("Org A").querySelector("td:last-child [title]")!;
  expect(rate.textContent).toContain("−0.8 pp");
  expect(rate.textContent).not.toContain("−16%");
  expect(row("Org B").querySelector("td:nth-child(2) [title]")?.textContent).toMatch(/差值 0$/);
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
  await choose(container, "复制表格");
  expect(written).toEqual(["组织\t藏书量（2026年11月）（万册）\nOrg A\t3.25\nOrg B\t3"]);
  const panel = container.querySelector('[data-comparison="mom"]')!;
  fireEvent.click(panel.querySelector("button")!);
  expect(panel.querySelector("caption")?.textContent).toBe("藏书量（万册）");
  expect(panel.querySelector('[data-delta="books"]')?.textContent).toContain("+0.25");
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
  expect(container.querySelector('[data-slot="stage-row"]')?.textContent).toContain("单位 册/人");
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
  expect(table.querySelector("thead th:last-child")?.textContent).toContain("未配对");
  expect(table.querySelector("tbody")?.textContent).not.toContain("未对比");
  const panel = container.querySelector('[data-comparison="run"]')!;
  fireEvent.click(panel.querySelector("button")!);
  expect(panel.querySelector('[data-delta="headcount"]')?.textContent).toContain("在职人数");
  expect(panel.querySelector("[data-comparison-gaps]")?.textContent).toContain("离职率");
});

test("对照只落在同组同一期的可见数值旁，不可比时只保留原因", () => {
  const payload = asTable({
    ...base,
    comparison: {
      ...comparison,
      current_label: "2026-09..2026-10",
      reference_label: "2026-08..2026-09",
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
  expect(body.querySelectorAll("[data-suppressed]")).toHaveLength(2);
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
  expect(detail).toContain(`${reference.title} → ${current.title}`);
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
