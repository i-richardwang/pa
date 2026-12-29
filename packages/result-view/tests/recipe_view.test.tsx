// @vitest-environment happy-dom
import { expect, jest, onTestFinished, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "./_dom.ts";
import type { CanonicalHybridStep, CanonicalHybridUnit } from "@pa/kernel/protocol";
import { parse } from "yaml";
import { diffYaml, recipeBlocks, toYaml, yamlLines } from "../src/compiler/recipe_yaml.ts";
import { metricSqlText } from "@pa/kernel/protocol";
import { DefinitionView } from "../src/components/DefinitionView.tsx";
import { SqlView } from "../src/components/SqlView.tsx";
import { RecipeView } from "../src/components/RecipeView.tsx";
import { base, button, click, p5Diff, recipe as stored } from "./_card.ts";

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
const reading = base.reading.uses.headcount!.reading;
const pre = (scope: ParentNode) => scope.querySelector("pre")!;

test("YAML 模式保留规范定义：屏幕上的文字、复制的文字与存储的定义是同一份", async () => {
  const written: string[] = [];
  let allowed = true;
  const copyText = async (text: string) => {
    written.push(text);
    return allowed;
  };
  const { container } = render(
    <DefinitionView reading={reading} recipe={recipe} copyText={copyText} />,
  );
  await click(button(container, "完整定义"));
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
  await click(button(container, "复制 YAML"));
  expect(written).toEqual([pre(container).textContent]);
  const control = button(container, "复制 YAML");
  expect(control.hasAttribute("data-copied")).toBe(true);
  expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("已复制 YAML");
  allowed = false;
  await click(control);
  expect(control.hasAttribute("data-copied")).toBe(false);
  expect(control.getAttribute("aria-label")).toBe("复制 YAML");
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
  expect(step("summary").querySelector('[role="note"]')?.getAttribute("aria-label")).toBe("有改动");
  expect(step("events").querySelector('[role="note"]')).toBeNull();
  expect(pre(container).textContent).toBe(toYaml(recipe));
  cleanup();

  const floating = { ...recipe, steps: [{ ...recipe.steps[0]!, version: undefined }] };
  const other = render(
    <RecipeView recipe={floating as CanonicalHybridUnit} onOpenMetric={() => {}} />,
  );
  expect(other.container.textContent).toContain("unit_id: leavers");
  expect(other.container.querySelector("button")).toBeNull();
});

function mockTimeouts() {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    jest.useRealTimers();
  });
  return (ms: number) =>
    act(() => {
      jest.advanceTimersByTime(ms);
    });
}

test("被带到的步骤滚入视野、取得焦点并亮一会儿；再次带到同一步重新点亮", () => {
  const advance = mockTimeouts();
  const lit = () => container.querySelector("[data-highlighted]")?.getAttribute("data-step");
  const { container, rerender } = render(<RecipeView recipe={recipe} />);
  expect(lit()).toBeUndefined();
  rerender(<RecipeView recipe={recipe} at={{ step: "summary" }} />);
  expect(lit()).toBe("summary");
  expect(document.activeElement).toBe(container.querySelector('[data-step="summary"]'));
  rerender(<RecipeView recipe={recipe} at={{ step: "events" }} />);
  expect(lit()).toBe("events");
  advance(1999);
  expect(lit()).toBe("events");
  advance(1);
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
  const view = (title: string) => (
    <DefinitionView reading={reading} recipe={{ ...recipe, title }} copyText={copyText} />
  );
  const { container, rerender } = render(view("甲"));
  await click(button(container, "完整定义"));
  await click(button(container, "复制 YAML"));
  rerender(view("乙"));
  await click(button(container, "复制 YAML"));
  await act(async () => {
    first.resolve(true);
  });
  expect(container.innerHTML).not.toContain("private-host-error");
  expect(container.querySelector('[aria-live="assertive"]')?.textContent).toContain("复制失败");
  await click(button(container, "复制 YAML"));
  expect(container.querySelector("[data-copied]")).not.toBeNull();
  rerender(view("丙"));
  expect(container.querySelector("[data-copied]")).toBeNull();
  const advance = mockTimeouts();
  await act(async () => {
    fireEvent.click(button(container, "复制 YAML"));
  });
  advance(1999);
  expect(container.querySelector("[data-copied]")).not.toBeNull();
  advance(1);
  expect(container.querySelector("[data-copied]")).toBeNull();
});

test("SQL 展开调用的所有步骤一起高亮，聚焦首块，改动提示和链接不污染复制原文", async () => {
  const metric = { id: "leavers", version: "2" };
  const sql = {
    blocks: [
      {
        text: `WITH
-- events · 离职人数 (leavers v2)
"source" AS (SELECT 'a''--b
c' AS "a""b"),`,
        sites: [{ step: "events" }],
        metric,
      },
      {
        text: '"events" AS (SELECT :year FROM "source")',
        sites: [{ step: "events" }, { step: "detail", via: ["events"] }],
      },
      { text: 'SELECT COUNT(*) FROM "events";', sites: [{ step: "summary" }] },
    ],
  };
  const opened: unknown[] = [];
  const { container } = render(
    <SqlView
      sql={sql}
      at={{ step: "events" }}
      changed={new Set(["events"])}
      onOpenMetric={(ref) => opened.push(ref)}
    />,
  );
  const blocks = container.querySelectorAll("[data-highlighted]");
  expect(blocks).toHaveLength(2);
  expect(document.activeElement).toBe(blocks[0]!);
  expect(container.querySelectorAll('[aria-label="有改动"].select-none')).toHaveLength(2);
  expect(pre(container).textContent).toBe(metricSqlText(sql));
  const link = container.querySelector("button")!;
  expect(link.textContent).toBe("离职人数 (leavers v2)");
  expect(link.previousElementSibling?.textContent).toBe("-- events · ");
  expect(link.classList.contains("decoration-dotted")).toBe(true);
  await click(link);
  expect(opened).toEqual([metric]);
});

test("异步定义保留待跳转步骤，切换格式不再次夺取焦点，带差异时两种格式只复制代码", async () => {
  const sql = { blocks: [{ text: "SELECT 1;", sites: [{ step: "by_org" }] }] };
  const loading = Promise.withResolvers<{ recipe: CanonicalHybridUnit; sql: typeof sql }>();
  const writes: string[] = [];
  const { container } = render(
    <DefinitionView
      reading={reading}
      diff={p5Diff}
      load={() => loading.promise}
      copyText={async (text) => {
        writes.push(text);
        return true;
      }}
    />,
  );
  window.sessionStorage.removeItem("pa.metric.definition.format");
  await click(button(container, "按员工编号去重计数"));
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  await act(async () => loading.resolve({ recipe: stored, sql }));
  const target = container.querySelector("[data-highlighted]");
  expect(target?.getAttribute("data-step")).toBe("by_org");
  expect(document.activeElement).toBe(target);
  for (const format of ["SQL", "YAML"]) {
    if (format === "YAML") {
      const toggle = button(container, "YAML");
      toggle.focus();
      await click(toggle);
      expect(document.activeElement).toBe(toggle);
      expect(container.querySelector("[data-highlighted]")).toBeNull();
    }
    expect(pre(container).querySelector('[role="note"][aria-label="有改动"]')).not.toBeNull();
    expect(container.querySelectorAll('button[aria-label^="复制"]')).toHaveLength(1);
    await click(button(container, `复制 ${format}`));
    expect(pre(container).textContent).toBe(writes.at(-1)!);
  }
  expect(writes).toEqual([metricSqlText(sql), toYaml(stored)]);
  await click(button(container, "SQL"));
  expect(container.querySelector("[data-highlighted]")).toBeNull();
});

test("定义面板捕获同步抛错与异步拒绝，仅显示面向读者的中文错误", async () => {
  let calls = 0;
  const load = () => {
    if (++calls === 1) throw new Error("TypeError: raw response");
    if (calls === 2) return Promise.reject(new Error("<html>内部异常</html>"));
    if (calls === 3) throw new Error("当前账号无权查看该定义");
    return Promise.resolve({ recipe });
  };
  const { container } = render(<DefinitionView reading={reading} load={load} />);
  await click(button(container, "完整定义"));
  const error = () => container.querySelector('[role="alert"]')?.textContent;
  for (const message of [
    "无法加载指标定义，请重试。",
    "无法加载指标定义，请重试。",
    "当前账号无权查看该定义",
  ]) {
    expect(error()).toBe(message);
    await click(button(container, "重试"));
  }
  expect(error()).toBeUndefined();
  expect(pre(container).textContent).toBe(toYaml(recipe));
});
