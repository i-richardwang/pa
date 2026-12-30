// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import { cleanup, render } from "./_dom.ts";
import {
  drillableCell,
  consoleRunUrl,
  hasDrilldown,
  recordBlockReason,
  recordLink,
  type CrystalBoxPayload,
  type GovernanceGate,
  type RunFacts,
} from "@pa/kernel/protocol";
import { CardFooter, RunBasis } from "../src/components/RunBasis.tsx";
import { ResultNotes } from "../src/components/CardHeader.tsx";
import { base, button, click } from "./_card.ts";

test("名单入口、直达链接和运行依据以同一单元格权限为准", () => {
  const card: CrystalBoxPayload = {
    ...base,
    columns: [base.columns[1]!, base.columns[2]!],
    rows: [{ org_name: { value: "A" }, headcount: { value: 21, suppressed: true } }],
  };
  const url = "https://pa.example/explore?run=run-1";
  const name = "headcount";
  const { container, rerender } = render(<RunBasis payload={card} />);
  expect(container.textContent).toContain("样本受隐私保护");
  expect(hasDrilldown(card)).toBe(false);
  expect(recordLink(url, card, { measure: name, kind: "records", row: 0 })).toBeUndefined();
  card.rows = [{ org_name: { value: null, suppressed: true }, headcount: { value: 12 } }];
  expect(recordBlockReason(card, name)).toBe("suppressed");
  card.rows = [{ org_name: { value: null }, headcount: { value: 0 } }];
  expect(drillableCell(card, name, 0)).toBe(true);
  expect(drillableCell(card, name, 0.5)).toBe(false);
  card.rows = [{ org_name: { value: "A" }, headcount: { value: null } }];
  expect(recordBlockReason(card, name)).toBe("empty");
  card.overall_row = { headcount: { value: 42 } };
  expect(drillableCell(card, name, "overall")).toBe(false);
  card.columns[1] = {
    ...card.columns[1]!,
    drilldown: { kind: "records", dimensions: ["org_name"], overall: "records" },
  };
  expect(hasDrilldown(card)).toBe(true);
  expect(recordLink(url, card, { measure: name, kind: "records", row: "overall" })).toBe(
    consoleRunUrl("https://pa.example", card.run_id, [
      { measure: name, row: "overall", kind: "records" },
    ]),
  );
  for (const [reason, text] of [
    ["permission", "当前权限仅支持汇总分析"],
    ["stale", "数据已更新"],
    ["unsupported", "该指标不支持查看构成记录"],
  ] as const) {
    card.columns[1] = { ...card.columns[1]!, drilldown: undefined, records_unavailable: reason };
    rerender(<RunBasis payload={card} />);
    expect(container.textContent).toContain(text);
    expect(
      recordLink(url, card, { measure: name, kind: "records", row: "overall" }),
    ).toBeUndefined();
  }
});

test("运行依据只写发生过的事：没有筛选与保护时整行不出现，全权查看者没有权限提示", () => {
  const show = (run_facts: RunFacts) => {
    const { container } = render(<RunBasis payload={{ ...base, run_facts }} />);
    const said = Array.from(container.querySelectorAll("dt"), (dt) => [
      dt.textContent,
      Array.from(dt.nextElementSibling!.querySelectorAll("p"), (p) => p.textContent),
    ]);
    cleanup();
    return said;
  };
  const facts: RunFacts = {
    bound_params: {},
    clock_points: ["2026-09", "2026-10", "2026-11"],
    watermarks: [
      { source_id: "a", source_title: "员工月末快照", through: "2026-11" },
      { source_id: "b", source_title: "离职事件", through: "2026-11" },
      { source_id: "c", source_title: "敬业度调研", through: "2026-09" },
    ],
    view_filters: [],
    gates: [],
  };
  expect(show(facts)).toEqual([
    ["观察时点", ["2026年9月 – 11月"]],
    ["数据截至", ["2026年11月员工月末快照、离职事件", "2026年9月敬业度调研"]],
  ]);
  const gates: GovernanceGate[] = [
    { kind: "viewer_scope", clauses: [{ orgs: ["产品部"], dept_ids: [] }] },
    { kind: "suppressed", thresholds: [5], cells: 2 },
  ];
  expect(
    show({
      ...facts,
      clock_points: ["2026-11"],
      watermarks: [],
      view_filters: [
        { title: "职族", filter: { column: "job_family", op: "in", values: ["技术", "产品"] } },
      ],
      gates,
    }),
  ).toEqual([
    ["观察时点", ["2026年11月"]],
    ["当前筛选", ["职族：技术、产品"]],
    ["数据保护", ["按你的数据权限，只统计组织「产品部」", "人数不足 5 人的单元格已隐藏，共 2 处"]],
  ]);
});

test("排查标识只进剪贴板；页脚的回执在时顶替权限提示", async () => {
  const written: string[] = [];
  const footer = (receipt?: string) => (
    <CardFooter
      payload={base}
      copyText={async (text) => written.push(text) > 0}
      recordsElsewhere="hint"
      receipt={receipt}
    />
  );
  const { container, rerender } = render(footer());
  expect(container.querySelector("[data-run-basis]")).toBeNull();
  expect(container.textContent).toContain("实名明细需在 PA Studio 查看");
  await click(button(container, "运行依据"));
  expect(container.textContent).not.toContain("run-1");
  await click(button(container, "复制排查标识"));
  expect(written).toEqual(["视图 view_00000000\n数据版本 20261201T000000Z\n运行 run-1"]);
  rerender(footer("已复制表格"));
  expect(container.querySelector('[role="status"]')?.textContent).toBe("已复制表格");
  expect(container.textContent).not.toContain("实名明细");
});

test("无法归到具体列的排除只在运行依据中说明事实，不点名其他指标", () => {
  const payload = {
    ...base,
    run_facts: {
      ...base.run_facts,
      gates: base.run_facts.gates.map((g) => (g.kind === "censored" ? { ...g, columns: [] } : g)),
    },
  };
  const { container } = render(
    <>
      <ResultNotes payload={payload} />
      <RunBasis payload={payload} />
    </>,
  );
  expect(container.querySelector('[data-governance="censored"]')).toBeNull();
  expect(container.textContent).toContain(
    "未满 18 个月观察期的样本已自动排除（2026年9月 2 条、2026年10月 3 条）",
  );
  expect(container.textContent).not.toContain("在职人数");
  expect(container.textContent).not.toContain("离职率");
});
