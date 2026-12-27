import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "./_dom.ts";
import type { CanonicalHybridStep, CanonicalHybridUnit } from "@pa/kernel/protocol";
import { parse } from "yaml";
import { diffYaml, recipeBlocks, toYaml, yamlLines } from "../src/compiler/recipe_yaml.ts";
import { RecipeView } from "../src/components/RecipeView.tsx";
import { base, button, click, recipe as stored } from "./_card.ts";

afterEach(cleanup);

const recipe: CanonicalHybridUnit = {
  ...stored,
  params: [{ name: "hire_year", type: "year", title: "入职年份", default: 2025 }],
  steps: [
    {
      id: "events",
      op: "call",
      unit_id: "leavers",
      version: "2",
      group_by: "group_by",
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
        },
      },
    },
  ],
  output: "summary",
};
const pre = (scope: ParentNode) => scope.querySelector("pre")!;

test("完整定义就是规范 YAML：屏幕上的文字、复制的文字与存储的定义是同一份", async () => {
  const written: string[] = [];
  let allowed = true;
  const copyText = async (text: string) => {
    written.push(text);
    return allowed;
  };
  const { container } = render(<RecipeView recipe={recipe} copyText={copyText} />);
  expect(pre(container).textContent).toBe(`id: headcount_by_org
title: 在职人数（按组织）
version: "3"
status: certified
space: certified
params:
  - name: hire_year
    type: year
    title: 入职年份
    default: 2025
steps:
  - id: events
    op: call
    unit_id: leavers
    version: "2"
    group_by: group_by
  - id: summary
    label: 汇总流失率
    op: aggregate
    from: events
    by: []
    measures:
      rate:
        op: safe_ratio
        numerator:
          op: count
          where: left_90d = 1
          title: 离职人数
        denominator:
          op: count_distinct
          column: employee_id
        title: 流失率
output: summary
`);
  expect(parse(pre(container).textContent)).toEqual(recipe);
  await click(button(container, "复制定义"));
  expect(written).toEqual([pre(container).textContent]);
  const control = button(container, "复制定义");
  expect(control.hasAttribute("data-copied")).toBe(true);
  expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("已复制定义");
  allowed = false;
  await click(control);
  expect(control.hasAttribute("data-copied")).toBe(false);
  expect(control.getAttribute("aria-label")).toBe("复制定义");
  expect(container.querySelector('[aria-live="assertive"]')?.textContent).toBe(
    "复制失败，请检查剪贴板权限",
  );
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

test("每种步骤的每个字段都原样写出，读回来仍是同一份定义", () => {
  const whole = { ...recipe, steps: FULL.map((step, i) => ({ ...step, id: `s${i}` })) };
  const text = toYaml(whole);
  expect(parse(text)).toEqual(whole);
  const blocks = recipeBlocks(whole);
  expect(blocks.flatMap(({ lines }) => lines.map((line) => `${line.text}\n`)).join("")).toBe(text);
  expect(blocks.flatMap(({ step }) => step?.id ?? [])).toEqual(whole.steps.map(({ id }) => id));
  for (const { step, lines } of blocks) if (step) expect(lines[0]!.text).toBe(`  - id: ${step.id}`);
});

test("像数字、布尔值、注释或多行的文字仍作为文字读回，说明里的缩进不会被当成步骤", () => {
  const texts = [
    "1",
    "true",
    "null",
    "a: b",
    "# 注释",
    "- 项",
    "第一行\n  - id: 不是步骤",
    " 空格 ",
  ];
  for (const text of texts) expect(parse(toYaml({ text }))).toEqual({ text });
  const described = { ...recipe, description: "steps:\n  - id: 不是步骤" };
  expect(recipeBlocks(described).flatMap(({ step }) => step?.id ?? [])).toEqual([
    "events",
    "summary",
  ]);
  expect(parse(toYaml(base.view_spec))).toEqual(base.view_spec);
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
  const told = (before: unknown, after: unknown) =>
    diffYaml(before, after).map(({ sign = " ", text }) => `${sign}${text}`);
  expect(told(aggregate("a = 1"), aggregate("a = 2"))).toEqual([
    " measures:",
    "   rate:",
    "     numerator:",
    "−      where: a = 1",
    "+      where: a = 2",
  ]);
  expect(told(aggregate("a = 1"), aggregate("a = 1"))).toEqual([]);
  expect(told(undefined, { by: ["org", "level"] })).toEqual(["+by: [org, level]"]);
  expect(yamlLines({ a: { b: 1 } }).map(({ indent }) => indent)).toEqual([0, 2]);
});

test("引用的指标可以打开，没写版本的打不开；有改动的步骤有标记", async () => {
  const opened: object[] = [];
  const { container } = render(
    <RecipeView
      recipe={recipe}
      changed={new Set(["summary"])}
      onOpenMetric={(ref) => opened.push(ref)}
    />,
  );
  await click(button(container, "leavers"));
  expect(opened).toEqual([{ id: "leavers", version: "2" }]);
  const step = (id: string) => container.querySelector(`[data-step="${id}"]`)!;
  expect(step("summary").textContent).toContain("有改动");
  expect(step("events").textContent).not.toContain("有改动");
  cleanup();

  const floating = { ...recipe, steps: [{ ...recipe.steps[0]!, version: undefined }] };
  const other = render(
    <RecipeView recipe={floating as CanonicalHybridUnit} onOpenMetric={() => {}} />,
  );
  expect(other.container.textContent).toContain("unit_id: leavers");
  expect(other.container.querySelector("button")).toBeNull();
});

test("被带到的步骤滚入视野、取得焦点并亮一会儿；再次带到同一步重新点亮", async () => {
  const lit = () => container.querySelector("[data-highlighted]")?.getAttribute("data-step");
  const { container, rerender } = render(<RecipeView recipe={recipe} />);
  expect(lit()).toBeUndefined();
  rerender(<RecipeView recipe={recipe} at={{ step: "summary" }} />);
  expect(lit()).toBe("summary");
  expect(document.activeElement).toBe(container.querySelector('[data-step="summary"]'));
  rerender(<RecipeView recipe={recipe} at={{ step: "events" }} />);
  expect(lit()).toBe("events");
  await act(() => new Promise((done) => setTimeout(done, 2050)));
  expect(lit()).toBeUndefined();
  rerender(<RecipeView recipe={recipe} at={{ step: "events" }} />);
  expect(lit()).toBe("events");
});

test("切换定义后忽略旧回执，宿主拒绝时不展示异常原文", async () => {
  const first = Promise.withResolvers<boolean>();
  let writes = 0;
  const copyText = async () => {
    if (++writes === 1) return first.promise;
    if (writes === 2) throw new Error("private-host-error");
    return true;
  };
  const view = (title: string) => <RecipeView recipe={{ ...recipe, title }} copyText={copyText} />;
  const { container, rerender } = render(view("甲"));
  await click(button(container, "复制定义"));
  rerender(view("乙"));
  await click(button(container, "复制定义"));
  await act(async () => {
    first.resolve(true);
  });
  expect(container.innerHTML).not.toContain("private-host-error");
  expect(container.querySelector('[aria-live="assertive"]')?.textContent).toContain("复制失败");
  await click(button(container, "复制定义"));
  expect(container.querySelector("[data-copied]")).not.toBeNull();
  rerender(view("丙"));
  expect(container.querySelector("[data-copied]")).toBeNull();
  await click(button(container, "复制定义"));
  await act(async () => {
    await Bun.sleep(2050);
  });
  expect(container.querySelector("[data-copied]")).toBeNull();
});
