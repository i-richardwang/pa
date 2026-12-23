import { expect, test } from "bun:test";
import type { DiffSummary, QueryComparison } from "@pa/kernel/protocol";
import type { ArtifactDrift } from "@pa/server/console-protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { DriftInspector } from "./DriftInspector";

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

test("口径变化逐条列出，不带差异行首的符号，也不重复所属关联的步骤", () => {
  const change = (description: string, group_with?: string) => ({ description, group_with });
  const html = renderToStaticMarkup(
    <DriftInspector
      comparison={{ comparable: true, deltas: [] } as unknown as QueryComparison}
      diff={
        {
          changed: true,
          summary: "一句话摘要",
          changes: [change("~ 修改分组维度：整体 → 「部门」"), change("+ 读取名单", "joined")],
        } as unknown as DiffSummary
      }
      drift={drift}
    />,
  );
  expect(html).toContain("<li>修改分组维度：整体 → 「部门」</li>");
  expect(html).not.toContain("读取名单");
  expect(html).not.toContain("一句话摘要");
});
