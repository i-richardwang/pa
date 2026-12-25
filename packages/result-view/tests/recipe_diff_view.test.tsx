import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "./_dom.ts";
import { type DefinitionDiff, DefinitionDiffSchema } from "@pa/kernel/protocol";
import { changedSteps, keptNames } from "../src/compiler/recipe_yaml.ts";
import { MetricChanges, RecipeDiffView } from "../src/components/RecipeDiffView.tsx";
import { button, click, labelled, p5Diff } from "./_card.ts";
import { column, field, leaf, literal, matched, op, read, turnover } from "./_reading.ts";

afterEach(cleanup);

const lines = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll(".font-mono > p"), (p) => p.textContent);
/** Every heading of the caliber's changes, with the two sides that stand under it. */
const told = (scope: ParentNode) =>
  Array.from(labelled(scope, "口径变化").querySelectorAll("dt"), (dt) => [
    dt.textContent,
    ...Array.from(dt.nextElementSibling!.querySelectorAll("p"), (p) => p.textContent),
  ]);
const NOTHING: Pick<DefinitionDiff, "changes" | "labels" | "steps" | "params" | "pins"> = {
  changes: [],
  labels: { base: {}, head: {} },
  steps: [],
  params: [],
  pins: [],
};
const { metadata: _, ...unnamed } = p5Diff;

test("先说业务上看得见的变化，沿用旧名的醒目提示；定义改动点开才看", async () => {
  expect(DefinitionDiffSchema.parse(p5Diff)).toEqual(p5Diff);
  const { container } = render(<RecipeDiffView diff={p5Diff} />);
  expect(labelled(container, "口径变化").querySelector("p")?.textContent).toBe("在职人数");
  expect(told(container)).toEqual([["处理规则", "+仅保留 职级 = P5"]]);
  expect(container.querySelector("[data-name-kept]")?.textContent).toBe(
    "定义已变，名称「在职人数」沿用",
  );
  expect([...keptNames(p5Diff)]).toEqual(["headcount", "by_org.headcount"]);
  const toggle = button(container, "定义改动（2 处）");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("[data-side]")).toBeNull();
  await click(toggle);
  expect(container.querySelectorAll("[data-side]").length).toBeGreaterThan(0);
});

test("只列改过的步骤，同一步前后逐行对照，名称与说明另成一段", () => {
  const { container } = render(<RecipeDiffView diff={p5Diff} defaultExpanded />);
  const steps = Array.from(container.querySelectorAll("[data-edited-step]"));
  expect(steps.map((s) => [s.querySelector("p")?.textContent, ...lines(s)])).toEqual([
    ["by_org按组织汇总", "−from: base", "+from: p5_only"],
    [
      "p5_only新增",
      "+id: p5_only",
      "+label: 只看 P5",
      "+op: filter",
      "+from: base",
      "+where: job_level = 'P5'",
    ],
  ]);
  expect(container.textContent).toContain("⋯ 1 步未变");
  expect(lines(labelled(container, "名称与说明"))).toEqual([
    "−title: 在职人数（按组织）",
    "+title: P5 在职人数",
  ]);
  expect([...changedSteps(p5Diff)]).toEqual(["by_org", "p5_only"]);
});

test("口径的各个部件都用名称说清改动前后，影响到哪个数就归在哪个数下", () => {
  const leavers = leaf(turnover, "events.value");
  const staff = leaf(turnover, "staff.value");
  const only = (figure: string) => [{ measure: "value", figure, name_kept: false }];
  const age = column("年龄", "age");
  const flag = field("x.flag", op(">=", age, literal(30)));
  const org = { column: "org_name", title: "组织" };
  const diff: DefinitionDiff = {
    ...unnamed,
    labels: {
      base: { value: "离职率", a: "分子", "x.flag": "年长", "events.value": "离职人数" },
      head: { value: "离职率", a: "分子", b: "分母", "x.flag": "资深", "staff.value": "在职人数" },
    },
    changes: [
      {
        part: "formula",
        before: leavers,
        after: op("/", staff, literal(2)),
        affects: [{ measure: "value", name_kept: true }],
      },
      {
        part: "aggregate",
        before: { fn: "avg", of: age },
        after: { fn: "quantile", of: age, quantile: 0.5 },
        affects: only("a"),
      },
      { part: "condition", before: flag, affects: only("a") },
      {
        part: "field",
        before: {
          fp: flag.fp,
          site: { step: "x" },
          title: "年长",
          term: op(">=", age, literal(30)),
        },
        after: {
          fp: flag.fp,
          site: { step: "x" },
          title: "资深",
          term: op(">=", age, literal(40)),
        },
        affects: only("b"),
      },
      { part: "grouping", before: [], after: [org], affects: only("b") },
      {
        part: "rows",
        before: read("staff", "员工月末快照", "观察月末"),
        after: read("staff", "员工月末快照", "年初"),
        affects: only("b"),
      },
      {
        part: "result",
        before: matched("left", "在职人数", "r"),
        after: matched("both", "在职人数", "r"),
        affects: [{ measure: "value", name_kept: true }],
      },
      {
        part: "rows",
        before: read("staff", "离职事件", "年初至今"),
        after: read("staff", "离职事件", "年初至今"),
        affects: only("b"),
      },
    ],
  };
  const { container } = render(<RecipeDiffView diff={diff} />);
  expect(
    Array.from(
      labelled(container, "口径变化").querySelectorAll("p.font-book"),
      (p) => p.textContent,
    ),
  ).toEqual(["离职率", "分子", "分母"]);
  expect(told(container)).toEqual([
    ["计算公式", "−离职人数", "+在职人数 ÷ 2"],
    [
      "结果处理",
      "−关联「在职人数」（按组织匹配），仅保留左侧分组",
      "+与「在职人数」合并对齐，两侧都保留（按组织匹配）",
    ],
    ["统计方式", "−年龄取平均", "+年龄取中位数"],
    ["筛选条件", "−年长"],
    ["计算字段", "−年长 = 年龄 ≥ 30", "+资深 = 年龄 ≥ 40"],
    ["分组方式", "−不分组", "+按组织分组"],
    [
      "数据来源",
      "−读取「员工月末快照」观察月末",
      "+读取「员工月末快照」年初",
      "读取「离职事件」年初至今文字相同，所依据的内容已变，详见定义改动",
    ],
  ]);
  expect(container.querySelector("[data-name-kept]")?.textContent).toBe(
    "定义已变，名称「离职率」沿用",
  );
});

test("计算变了却定位不到部件时如实说明，并直接展开定义改动", () => {
  const { container } = render(<RecipeDiffView diff={{ ...unnamed, changes: [] }} />);
  expect(container.querySelector("p")?.textContent).toBe(
    "计算有变化，未能定位到口径部件，请查看下方定义改动",
  );
  expect(container.textContent).not.toContain("相同");
  expect(button(container, "定义改动（2 处）").getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelectorAll("[data-edited-step]")).toHaveLength(2);
});

test("删除的步骤、参数、主度量与引用内部的改动都写明位置", () => {
  const diff: DefinitionDiff = {
    ...unnamed,
    unchanged_steps: 0,
    steps: [
      {
        site: { step: "old" },
        before: { id: "old", op: "filter", from: "base", where: "a > 1" },
      },
      {
        site: { step: "rows", via: ["events", "nested"] },
        before: { id: "events__nested__rows", op: "filter", from: "x", where: "b = 1" },
        after: { id: "events__nested__rows", op: "derive", from: "x", cols: { b: "c" } },
      },
    ],
    params: [
      { name: "level", before: { name: "level", type: "string", title: "职级", default: "P5" } },
      {
        name: "year",
        before: { name: "year", type: "year", title: "年份", default: 2024 },
        after: { name: "year", type: "year", title: "年份", default: 2025 },
      },
    ],
    primary_measure: { before: "a", after: "b" },
  };
  const { container } = render(<RecipeDiffView diff={diff} defaultExpanded />);
  const [removed, inner] = Array.from(container.querySelectorAll("[data-edited-step]"));
  expect(removed!.querySelector("p")?.textContent).toBe("old删除");
  expect(lines(removed!)).toEqual(["−id: old", "−op: filter", "−from: base", "−where: a > 1"]);
  expect(inner!.textContent).toContain("在引用的指标内，经 events → nested");
  expect(lines(inner!)).toEqual([
    "−op: filter",
    "+op: derive",
    "−where: b = 1",
    "+cols:",
    "+  b: c",
  ]);
  expect(lines(labelled(container, "参数"))).toEqual([
    "−name: level",
    "−type: string",
    "−title: 职级",
    "−default: P5",
    "−default: 2024",
    "+default: 2025",
  ]);
  expect(lines(labelled(container, "主度量"))).toEqual([
    "−primary_measure: a",
    "+primary_measure: b",
  ]);
  expect(button(container, "定义改动（5 处）")).toBeDefined();
  expect(container.querySelector('[aria-label="名称与说明"]')).toBeNull();
  expect(container.textContent).not.toContain("步未变");
  expect([...changedSteps(diff)]).toEqual(["events"]);
});

test("计算没变时按改动的性质说明；引用换版本写明从哪版到哪版并能打开新版", async () => {
  const renamed: DefinitionDiff = { ...p5Diff, ...NOTHING, equivalence: "wording" };
  const { container } = render(<RecipeDiffView diff={renamed} />);
  expect(container.textContent).toBe(
    "仅名称、说明、显示倍率或引用版本有调整，计算逻辑不变。定义改动",
  );
  cleanup();

  const called = render(
    <RecipeDiffView
      diff={{ ...unnamed, ...NOTHING, equivalence: "interface", primary_measure: { after: "b" } }}
    />,
  );
  expect(called.container.textContent).toBe("参数或主度量有调整，计算逻辑不变。定义改动（1 处）");
  cleanup();

  const opened: object[] = [];
  const pinned: DefinitionDiff = {
    ...unnamed,
    ...NOTHING,
    equivalence: "wording",
    pins: [
      { step_id: "events", unit_id: "leavers", before: "1", after: "2" },
      { step_id: "gone", unit_id: "unknown_unit", before: "1", after: "3" },
    ],
  };
  const pins = render(
    <RecipeDiffView diff={pinned} reading={turnover} onOpenMetric={(ref) => opened.push(ref)} />,
  );
  const list = labelled(pins.container, "引用版本变化");
  expect(Array.from(list.children, (li) => li.textContent)).toEqual([
    "离职人数v1 → v2",
    "unknown_unitv1 → v3",
  ]);
  expect(pins.container.textContent).not.toContain("定义改动");
  await click(button(list, "离职人数"));
  expect(opened).toEqual([{ id: "leavers", version: "2", title: "离职人数" }]);
  cleanup();

  const same = render(
    <RecipeDiffView diff={{ ...unnamed, ...NOTHING, equivalence: "identical" }} />,
  );
  expect(same.container.textContent).toBe("两边的定义完全相同。");
});

test("一个指标的差异不另起标题，多个才逐项分组", () => {
  const change = { use_id: "m_0", unit_id: "m_0a1b2c3d", title: "P5 在职人数", diff: p5Diff };
  const lone = render(<MetricChanges changes={[change]} />);
  expect(lone.container.querySelector("h4")).toBeNull();
  cleanup();
  const renamed: DefinitionDiff = { ...p5Diff, ...NOTHING, equivalence: "wording" };
  const other = { ...change, use_id: "m_1", title: "期末人数", diff: renamed };
  const { container } = render(<MetricChanges changes={[change, other]} />);
  expect(Array.from(container.querySelectorAll("h4"), (h) => h.textContent)).toEqual([
    "P5 在职人数",
    "期末人数",
  ]);
  expect(labelled(container, "期末人数").querySelector('[aria-label="口径变化"]')).toBeNull();
});
