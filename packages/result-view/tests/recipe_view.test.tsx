import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "./_dom.ts";
import type { CanonicalHybridStep, CanonicalHybridUnit } from "@pa/kernel/protocol";
import { diffLines, stepLines } from "../src/compiler/recipe_lines.ts";
import { RecipeView } from "../src/components/RecipeView.tsx";
import { base, button, click, labelled } from "./_card.ts";

afterEach(cleanup);

const recipe: CanonicalHybridUnit = {
  ...base.hybrid_unit,
  params: [
    { name: "hire_year", type: "year", title: "入职年份", default: 2025 },
    { name: "group_by", type: "dimensions", title: "分组维度", default: [] },
    { name: "floor", type: "number", title: "下限" },
  ],
  steps: [
    {
      id: "events",
      op: "call",
      unit_id: "leavers",
      version: "2",
      args: { group_by: "param(group_by)" },
    },
    {
      id: "summary",
      label: "汇总流失率",
      op: "aggregate",
      from: "events",
      by: [],
      measures: {
        rate: {
          op: "safe_ratio",
          numerator: { op: "count", where: "left_90d = 1", title: "离职人数" },
          denominator: { op: "count_distinct", column: "employee_id" },
          title: "流失率",
          quantity: "rate",
        },
      },
    },
  ],
  output: "summary",
};

const lines = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll("p.font-mono"), (p) => p.textContent);

test("配方按步骤排成缩进的键值行，不出现 JSON 的引号与括号", () => {
  const { container } = render(<RecipeView recipe={recipe} />);
  expect(lines(labelled(container, "参数"))).toEqual([
    "hire_year:year = 2025入职年份",
    "group_by:dimensions = []分组维度",
    "floor:number下限",
  ]);
  const [events, summary] = Array.from(container.querySelectorAll("[data-step]"));
  expect(events!.querySelector("p")?.textContent).toBe("引用指标events");
  expect(lines(events!)).toEqual([
    "unit_id:leavers",
    "version:2",
    "args:",
    "group_by:param(group_by)",
  ]);
  expect(summary!.querySelector("p")?.textContent).toBe("分组汇总summary汇总流失率");
  expect(lines(summary!)).toEqual([
    "from:events",
    "by:[]",
    "measures:",
    "rate:safe_ratio流失率 · 比率",
    "numerator:count(*) where left_90d = 1离职人数",
    "denominator:count_distinct(employee_id)",
  ]);
  expect(container.textContent).not.toMatch(/[{}"]/);
  expect(container.querySelector("button")).toBeNull();
});

const flat = (step: CanonicalHybridStep) =>
  stepLines(step).map(
    ({ depth, name, value, note }) =>
      `${"  ".repeat(depth)}${[name, value, note].filter((x) => x !== undefined).join(" | ")}`,
  );

test("度量与列就叫 title、quantity、numerator 时，配方仍写出它们的完整定义", () => {
  const measures = {
    title: { op: "sum", column: "fte", title: "全职当量", quantity: "stock" },
    quantity: { op: "count", where: "level = 'P5'" },
    numerator: { op: "quantile", column: "age", quantile: 0.5, title: "年龄中位数" },
    denominator: {
      op: "safe_ratio",
      numerator: { op: "count" },
      denominator: { op: "corr", column: "age", column_b: "tenure" },
    },
    expr: { op: "avg", column: "age", where: { kind: "not" } },
  } as const;
  expect(flat({ id: "m", op: "aggregate", from: "a", by: ["title"], measures })).toEqual([
    "from | a",
    "by | title",
    "measures",
    "  title | sum(fte) | 全职当量 · 存量",
    "  quantity | count(*) where level = 'P5'",
    "  numerator | quantile(age, 0.5) | 年龄中位数",
    "  denominator | safe_ratio",
    "    numerator | count(*)",
    "    denominator | corr(age, tenure)",
    "  expr | avg(age)",
    "    where",
    "      kind | not",
  ]);
  expect(
    flat({
      id: "d",
      op: "derive",
      from: "a",
      cols: { title: "a + b", quantity: { expr: "c", title: "丙" }, numerator: "d" },
    }),
  ).toEqual(["from | a", "cols", "  title | a + b", "  quantity | c | 丙", "  numerator | d"]);
  expect(
    flat({
      id: "w",
      op: "window",
      from: "a",
      by: [],
      order: [],
      functions: { title: { fn: "rank" }, quantity: { fn: "count", frame: "partition" } },
    }),
  ).toEqual([
    "from | a",
    "by | []",
    "order | []",
    "functions",
    "  title | rank()",
    "  quantity | count(*) partition",
  ]);
  const { container } = render(
    <RecipeView
      recipe={{
        ...recipe,
        steps: [
          { id: "m", op: "aggregate", from: "a", by: [], measures },
          { id: "c", op: "call", unit_id: "x", args: { title: "param(title)", quantity: 3 } },
        ],
      }}
    />,
  );
  expect(container.textContent).toContain("title:sum(fte)全职当量 · 存量");
  expect(container.textContent).toContain("title:param(title)quantity:3");
  expect(container.textContent).not.toMatch(/\[object Object\]|undefined/);
});

const GUARD = {
  anchor_col: "hired",
  window: "90 day",
  policy: "flag_immature",
  flag_column: "mature",
} as const;
/** Every operator with all the fields it can carry. */
const FULL: CanonicalHybridStep[] = [
  { id: "s", op: "scan", source: "staff", time: "at(clock)", alias_org_context: "在职组织" },
  {
    id: "s",
    op: "survey_summarize",
    source: "q12",
    time: { mode: "latest" },
    where: "a = 1",
    answer_derive: { top2: "q01 >= 4" },
    by: ["org"],
    measures: { n: { op: "count" } },
    alias_org_context: "调研组织",
  },
  {
    id: "s",
    op: "attach_survival",
    from: "a",
    source: "flow",
    time: "history",
    entity_col: "employee_id",
    extra_on: ["month = state_month"],
    right_prefix: "later",
    horizon_guard: GUARD,
  },
  { id: "s", op: "call", unit_id: "leavers", version: "2", args: { year: 2025 } },
  { id: "s", op: "filter", from: "a", where: "b = 2" },
  { id: "s", op: "select", from: "a", cols: ["x"] },
  { id: "s", op: "derive", from: "a", cols: { x: "y" } },
  { id: "s", op: "dedupe", from: "a", by: ["x"], order: ["y asc"], keep: "first" },
  { id: "s", op: "window", from: "a", by: ["x"], order: ["y asc"], functions: {} },
  { id: "s", op: "aggregate", from: "a", by: ["x"], measures: {} },
  { id: "s", op: "union", inputs: ["a", "b"], mode: "all" },
  { id: "s", op: "sort_limit", from: "a", order: ["y desc"], limit: 5 },
  ...(["left_join", "full_join", "inner_join", "semi_join", "anti_join"] as const).map((op) => ({
    id: "s",
    op,
    left: "a",
    right: "b",
    on: ["x"],
    right_prefix: "r",
    org_attribution: { mode: "explicit" as const, org_column: "org", context_label: "编制" },
    horizon_guard: GUARD,
  })),
];

test("每种步骤的每个字段都排得出来，语法树形式的表达式逐层展开", () => {
  for (const step of FULL) {
    const { id: _, op, ...fields } = step;
    const names = stepLines(step).flatMap(({ depth, name }) => (depth ? [] : name));
    expect([op, names.toSorted()]).toEqual([op, Object.keys(fields).toSorted()]);
  }
  expect(flat(FULL[2]!).slice(-5)).toEqual([
    "horizon_guard",
    "  anchor_col | hired",
    "  window | 90 day",
    "  policy | flag_immature",
    "  flag_column | mature",
  ]);
  expect(flat(FULL[1]!).slice(1, 3)).toEqual(["time", "  mode | latest"]);
  expect(
    flat({
      id: "d",
      op: "derive",
      from: "a",
      cols: { x: { expr: { kind: "column", args: [{ name: "y" }] }, title: "丙" } },
    }),
  ).toEqual([
    "from | a",
    "cols",
    "  x | 丙",
    "    expr",
    "      kind | column",
    "      args",
    "        -",
    "          name | y",
  ]);
  expect(
    flat({ id: "s", op: "select", from: "a", cols: ["x", { column: "y", as: "z", title: "乙" }] }),
  ).toEqual(["from | a", "cols", "  x", "  y as z | 乙"]);
});

test("逐行对比只留改动的行和它们所属的上级，没动的不列", () => {
  const aggregate = (where: string): CanonicalHybridStep => ({
    id: "m",
    op: "aggregate",
    from: "a",
    by: ["org"],
    measures: {
      rate: {
        op: "safe_ratio",
        numerator: { op: "count", where },
        denominator: { op: "count" },
      },
      total: { op: "count" },
    },
  });
  const [before, after] = [aggregate("a = 1"), aggregate("a = 2")].map(stepLines);
  expect(
    diffLines(before!, after!).map(({ sign = " ", name, value = "" }) => `${sign}${name}:${value}`),
  ).toEqual([
    " measures:",
    " rate:safe_ratio",
    "−numerator:count(*) where a = 1",
    "+numerator:count(*) where a = 2",
  ]);
  expect(diffLines(before!, before!)).toEqual([]);
});

test("引用的指标可以打开；有改动的步骤有标记，被定位的步骤滚入视野并取得焦点", async () => {
  const opened: object[] = [];
  const { container, rerender } = render(
    <RecipeView
      recipe={recipe}
      highlightSteps={new Set(["summary"])}
      onOpenMetric={(ref) => opened.push(ref)}
    />,
  );
  await click(button(container, "leavers"));
  expect(opened).toEqual([{ id: "leavers", version: "2" }]);
  // A call that names no version leads nowhere certain.
  const floating = { ...recipe, steps: [{ ...recipe.steps[0]!, version: undefined }] };
  const other = render(
    <RecipeView recipe={floating as CanonicalHybridUnit} onOpenMetric={() => {}} />,
  );
  expect(other.container.textContent).toContain("unit_id:leavers");
  expect(other.container.querySelector("button")).toBeNull();
  const step = (id: string) => container.querySelector(`[data-step="${id}"]`)!;
  expect(step("summary").textContent).toContain("有改动");
  expect(step("events").textContent).not.toContain("有改动");
  expect(container.querySelector("[data-highlighted]")).toBeNull();
  rerender(<RecipeView recipe={recipe} highlightStepId="summary" />);
  expect(container.querySelector("[data-highlighted]")).toBe(step("summary"));
  expect(document.activeElement).toBe(step("summary"));
});

test("复制配方给出规范 JSON，排查标识逐行写名称与取值，剪贴板拒绝时如实说明", async () => {
  const written: string[] = [];
  let allowed = true;
  const { container } = render(
    <RecipeView
      recipe={recipe}
      copyText={async (text) => {
        written.push(text);
        return allowed;
      }}
      traceIdentity={[
        ["指标", "leavers v2"],
        ["运行", "run-1"],
      ]}
    />,
  );
  expect(container.textContent).not.toContain("run-1");
  await click(button(container, "复制配方"));
  expect(JSON.parse(written[0]!)).toEqual(recipe);
  expect(button(container, "已复制配方")).toBeDefined();
  allowed = false;
  await click(button(container, "复制排查标识"));
  expect(written[1]).toBe("指标 leavers v2\n运行 run-1");
  expect(button(container, "复制失败，请检查剪贴板权限")).toBeDefined();
});
