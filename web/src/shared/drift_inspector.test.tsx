import { expect, test } from "bun:test";
import type { MetricChange, QueryComparison } from "@pa/kernel/protocol";
import type { ArtifactDrift } from "@pa/server/console-protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { DriftInspector } from "./DriftInspector";
import { cityDiff } from "../../tests/definitions";

const drift = {
  logic: { status: "current", resolved_version: "1", latest_version: "1" },
  vintage: { status: "drifted", resolved_vintage: "a", current_vintage: "b" },
} as unknown as ArtifactDrift;

const delta = (org: string, months: [string, string]) => ({
  key_values: { org },
  measure_key: "hc",
  measure_title: "在职人数",
  reference_value: 10,
  current_value: 12,
  diff: 2,
  pct_change: 0.2,
  reference_clock_label: months[0],
  clock_label: months[1],
});

const count = (deltas: ReturnType<typeof delta>[], text: string) =>
  renderToStaticMarkup(
    <DriftInspector
      comparison={
        { comparable: true, suppressed_delta_count: 0, deltas } as unknown as QueryComparison
      }
      drift={drift}
    />,
  ).split(text).length - 1;

test("新旧两侧的月份全表一致时只在标题旁写一次，不一致时逐行写明", () => {
  const next = ["2026年10月", "2026年11月"] as [string, string];
  expect(count([delta("Org A", next), delta("Org B", next)], "2026年10月")).toBe(1);
  expect(
    count([delta("Org A", next), delta("Org B", ["2026年9月", "2026年11月"])], "2026年11月"),
  ).toBe(2);
});

test("两侧是同一个月时月份属于分组名称，标题旁不写", () => {
  const same = ["2026年11月", "2026年11月"] as [string, string];
  expect(count([delta("Org A", same)], "2026年11月 · Org A")).toBe(1);
  expect(count([delta("Org A", same)], "2026年11月")).toBe(1);
});

test("只比较一个指标时表头写一次显示单位，多个指标各行注明自己的单位", () => {
  const amount = (org: string) => ({
    ...delta(org, ["2026年10月", "2026年11月"]),
    measure_key: "amount",
    measure_title: "总额",
    value_unit: { symbol: "元", scale: "万" },
    reference_value: 10000,
    current_value: 12000,
    diff: 2000,
  });
  const rows = [amount("Org A"), amount("Org B")];
  expect(count(rows, "总额（万元）")).toBe(1);
  expect(count(rows, "+0.2")).toBe(2);
  const average = {
    ...amount("Org A"),
    measure_key: "average",
    measure_title: "人均费用",
    value_unit: { symbol: "元/人月" },
  };
  expect(count([...rows, average], "总额（万元）")).toBe(2);
  expect(count([...rows, average], "人均费用（元/人月）")).toBe(1);
});

test("只出现在一个版本里的分组如实说明，两个版本齐全时不提", () => {
  const html = (patch: Partial<QueryComparison>) =>
    renderToStaticMarkup(
      <DriftInspector
        comparison={
          {
            comparable: true,
            suppressed_delta_count: 0,
            deltas: [delta("Org A", ["2026年11月", "2026年11月"])],
            ...patch,
          } as unknown as QueryComparison
        }
        drift={drift}
      />,
    );
  expect(html({ unmatched_current_count: 1, unmatched_reference_count: 2 })).toContain(
    "另有 1 项仅最新版本有、2 项仅锁定版本有，未计算差值。",
  );
  expect(html({})).not.toContain("未计算差值");
});

test("口径变化按指标逐步展开定义改动，没有变化时不设这一节", () => {
  const change = (title: string): MetricChange => ({
    use_id: title,
    unit_id: "headcount",
    title,
    diff: cityDiff(
      { id: "headcount", version: "1", title },
      { id: "headcount", version: "2", title },
      "北京",
    ),
  });
  const html = (diffs?: MetricChange[]) =>
    renderToStaticMarkup(
      <DriftInspector
        comparison={{ comparable: true, deltas: [], diffs } as unknown as QueryComparison}
        drift={drift}
      />,
    );
  const changed = html([change("在职人数"), change("离职人数")]);
  expect(changed).toContain("口径变化");
  expect(changed.split("city = &#x27;北京&#x27;")).toHaveLength(3);
  expect(changed).toContain("离职人数");
  expect(changed).toContain("2 步未变");
  expect(html()).not.toContain("口径变化");
});
