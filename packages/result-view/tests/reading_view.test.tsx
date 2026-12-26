import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "./_dom.ts";
import { type Definition, DefinitionSchema } from "@pa/kernel/protocol";
import { ReadingView } from "../src/components/ReadingView.tsx";
import { base, button, click, exact, labelled } from "./_card.ts";
import {
  column,
  define,
  EMPLOYEE,
  field,
  figure,
  headcount,
  leaf,
  leavers,
  literal,
  matched,
  op,
  param,
  read,
  rows,
  simple,
  step,
  turnover,
  use,
  usesOf,
} from "./_reading.ts";

afterEach(cleanup);

/** Every entry of the definition lists under `scope`: its heading and the lines that stand under it. */
const entries = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll("dt"), (dt) => [
    dt.textContent,
    Array.from(dt.nextElementSibling!.querySelectorAll("p"), (p) => p.textContent),
  ]);
const formula = (scope: ParentNode) => scope.querySelector("[data-formula]")?.textContent;
/** One count over one set of rows, as the metric behind a card has it. */
const counted = base.reading.uses.headcount!.reading;
const KEPT = "⚠ 定义已变，名称沿用";

/** 90 天内离职的人数 ÷ 满 90 天的人数, both over the same rows. */
const left = field("flag.left_90d", op("<=", column("在职天数", "days"), literal(90)));
const cohort = rows(
  "cohort",
  [
    read("cohort", "入职事件", "全年"),
    step("f", { r: "filter", where: op("!=", column("入职类型", "kind"), literal("返聘")) }),
    step("joined", {
      r: "match",
      keep: "left",
      with: "leaves",
      target_title: "离职事件",
      on: [[EMPLOYEE, EMPLOYEE]],
    }),
  ],
  {
    fields: {
      "flag.left_90d": {
        fp: left.fp,
        site: { step: "flag" },
        title: "90 天内离职",
        term: op("<=", column("在职天数", "days"), literal(90)),
      },
      "flag.unused": {
        fp: left.fp,
        site: { step: "flag" },
        title: "没人用的列",
        term: literal(1),
      },
    },
  },
);
const attritionFigures = {
  "summary.rate.numerator": figure("90 天内离职的人数", cohort, {
    where: op("=", left, literal(1)),
  }),
  "summary.rate.denominator": figure("满 90 天的人数", cohort),
};
const attrition: Definition = define(
  [
    {
      title: "90 天流失率",
      formula: op(
        "/",
        leaf({ figures: attritionFigures }, "summary.rate.numerator"),
        leaf({ figures: attritionFigures }, "summary.rate.denominator"),
      ),
    },
  ],
  {
    figures: attritionFigures,
    rows: [cohort, { ...leavers.rows.leaves!, org_context: "离职时点组织" }],
    org_context: "入职时点组织",
  },
);

test("算式只会重复指标名时不画，直接说明统计方式、来源与范围", () => {
  for (const reading of [base.reading, counted, attrition, turnover])
    expect(DefinitionSchema.parse(reading)).toEqual(reading);
  const { container } = render(<ReadingView reading={counted} title="在职人数" />);
  expect(container.querySelector("[data-formula]")).toBeNull();
  expect(container.querySelector("h4")).toBeNull();
  expect(entries(container)).toEqual([
    ["统计方式", ["按员工编号去重计数"]],
    ["数据来源", ["员工月末快照 · 观察月末"]],
    ["默认范围", ["用工类型 = 正式员工"]],
    ["组织归属", ["在职时点组织"]],
  ]);
});

test("口径写明基本单位和显示单位，单一引用的单位收起后仍可见", async () => {
  const unit = { symbol: "人", scale: "万" } as const;
  const measure = { ...headcount.measures[0]!, value_unit: unit };
  const reading = { ...headcount, measures: [measure] };
  const single = render(<ReadingView reading={reading} title={measure.title} />);
  expect(entries(single.container)).toContainEqual(["数值单位", ["人（显示为万人）"]]);
  const uses = usesOf(use("staff", "headcount", reading));
  const called = define([{ ...measure, formula: leaf({ uses }, "staff.value") }], { uses });
  const { container } = render(<ReadingView reading={called} />);
  expect(container.textContent!.split("人（显示为万人）")).toHaveLength(2);
  await click(exact(container, "在职人数"));
  expect(container.textContent).toContain("单位 人（显示为万人）");
});

test("比值口径区分人均单位与百分比，并写明分项单位", () => {
  const numerator = "summary.rate.numerator";
  const figures = {
    ...attrition.figures,
    [numerator]: { ...attrition.figures[numerator]!, value_unit: { symbol: "人" } },
  };
  const base = { ...attrition.measures[0]!, quantity: "rate" as const };
  const measures = [
    { ...base, key: "average", title: "人均费用", value_unit: { symbol: "元/人月" } },
    { ...base, key: "percent", value_unit: "percent" as const },
    { ...base, key: "legacy" },
  ];
  const { container } = render(<ReadingView reading={{ ...attrition, figures, measures }} />);
  expect(entries(container).filter(([term]) => term === "数值单位")).toEqual([
    ["数值单位", ["元/人月"]],
    ["数值单位", ["%"]],
    ["数值单位", ["%"]],
  ]);
  expect(container.textContent).toContain("按员工编号去重计数，单位 人");
});

test("同一批记录的分子分母只列一次来源，条件写在各自的数上；计算字段只列名称，点开才写算法", async () => {
  const { container } = render(<ReadingView reading={attrition} title="新员工流失" />);
  expect(container.querySelector("h4")?.textContent).toBe("90 天流失率");
  expect(formula(container)).toBe("90 天内离职的人数 ÷ 满 90 天的人数");
  expect(entries(container)).toEqual([
    [
      "统计方式",
      [
        "90 天内离职的人数：按员工编号去重计数，仅计 90 天内离职 = 1",
        "满 90 天的人数：按员工编号去重计数",
      ],
    ],
    ["数据来源", ["入职事件 · 全年"]],
    [
      "处理规则",
      [
        "仅保留 入职类型 ≠ 返聘",
        "关联「离职事件」（按员工编号匹配），仅保留左侧记录",
        "读取「离职事件」年初至今",
      ],
    ],
    ["计算字段", []],
    // The rows joined against are not the ones the figures are attributed by.
    ["组织归属", ["入职时点组织"]],
  ]);
  const fields = labelled(container, "展开计算字段的算法");
  expect(fields.textContent).toBe("90 天内离职");
  expect(container.textContent).not.toContain("在职天数");
  await click(fields);
  expect(entries(container).find(([term]) => term === "计算字段")?.[1]).toEqual([
    "90 天内离职 = 在职天数 ≤ 90",
  ]);
  // Names a reader has never been given stay in the recipe.
  expect(container.textContent).not.toMatch(/[a-z]+_[a-z]+/);
});

test("参数写本次运行的取值，没有运行时写默认值，两者都没有时写参数标题", () => {
  const year = op("=", column("入职年份", "hire_year"), param("hire_year", "统计年份"));
  const reading = simple(
    "入职人数",
    rows("hires", [
      read("hires", "入职事件", "全年"),
      step("f", { r: "filter", where: year }),
      step("g", {
        r: "filter",
        where: op("in", column("职级", "level"), param("levels", "职级范围")),
      }),
    ]),
  );
  const rules = (view: Partial<Parameters<typeof ReadingView>[0]>) => {
    const { container } = render(<ReadingView reading={reading} title="入职人数" {...view} />);
    const told = entries(container).find(([term]) => term === "处理规则")![1];
    cleanup();
    return told;
  };
  expect(rules({})).toEqual(["仅保留 入职年份 = 〈统计年份〉", "仅保留 职级 ∈ 〈职级范围〉"]);
  expect(rules({ params: { hire_year: 2024 } })).toEqual([
    "仅保留 入职年份 = 2024",
    "仅保留 职级 ∈ 〈职级范围〉",
  ]);
  expect(rules({ params: { hire_year: 2025, levels: ["P5", "P6"] } })).toEqual([
    "仅保留 入职年份 = 2025",
    "仅保留 职级 ∈ P5、P6",
  ]);
});

test("两侧结果怎样取舍写在明处：保留双方与只留一侧一眼可辨", () => {
  const result = (keep: Parameters<typeof matched>[0]) => {
    const { container } = render(
      <ReadingView reading={{ ...turnover, result: [matched(keep, "离职人数", "events")] }} />,
    );
    const told = entries(container).find(([term]) => term === "结果处理")![1];
    cleanup();
    return told;
  };
  expect(result("both")).toEqual(["与「离职人数」合并对齐，两侧都保留（按组织匹配）"]);
  expect(result("left")).toEqual(["关联「离职人数」（按组织匹配），仅保留左侧分组"]);
  expect(result("matched")).toEqual(["仅保留能对应到「离职人数」的分组（按组织匹配）"]);
  expect(result("present")).toEqual(["仅保留在「离职人数」中出现的分组（按组织匹配）"]);
  expect(result("absent")).toEqual(["剔除在「离职人数」中出现的分组（按组织匹配）"]);
});

test("引用的指标在自己的位置展开口径，归属不同的收起后仍注明", async () => {
  const { container } = render(<ReadingView reading={turnover} title="离职率" />);
  expect(formula(container)).toBe("离职人数（缺失时按 0 计算） ÷ 在职人数");
  expect(container.querySelector("[data-formula] button")).toBeNull();
  const events = exact(container, "离职人数");
  expect(events.getAttribute("aria-expanded")).toBe("true");
  const panel = document.getElementById(events.getAttribute("aria-controls")!)!;
  expect(entries(panel)).toEqual([
    ["统计方式", ["按员工编号去重计数"]],
    ["数据来源", ["离职事件 · 年初至今"]],
    ["组织归属", ["离职时点组织"]],
  ]);
  await click(events);
  expect(events.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".group\\/call")?.textContent).toBe(
    "离职人数离职事件 · 年初至今组织归属按离职时点组织",
  );
});

test("引用的指标有去处时点名称即打开那个版本，展开由旁边的按钮负责", async () => {
  const opened: object[] = [];
  const { container } = render(
    <ReadingView reading={turnover} title="离职率" onOpenMetric={(ref) => opened.push(ref)} />,
  );
  await click(exact(container.querySelector("[data-formula]")!, "离职人数"));
  expect(opened).toEqual([{ id: "leavers", version: "2", title: "离职人数" }]);
  await click(labelled(container, "收起「离职人数」的口径"));
  expect(labelled(container, "展开「离职人数」的口径")).toBeDefined();
});

test("算式里同一计算的两个版本各自打开自己的版本，不按显示名反查", async () => {
  const uses = usesOf(
    use("now", "headcount", headcount, { version: "1" }),
    use("then", "headcount", headcount, { version: "2" }),
  );
  const reading = define(
    [
      {
        title: "人数之比",
        formula: op("/", leaf({ uses }, "now.value"), leaf({ uses }, "then.value")),
      },
    ],
    { uses },
  );
  const opened: string[] = [];
  const { container } = render(
    <ReadingView
      reading={reading}
      title="人数之比"
      onOpenMetric={({ id, version }) => opened.push(`${id}@${version}`)}
    />,
  );
  expect(formula(container)).toBe("在职人数 ÷ 在职人数");
  const operands = container.querySelectorAll<HTMLElement>("[data-formula] button");
  expect(Array.from(operands, (button) => button.title)).toEqual(["headcount v1", "headcount v2"]);
  for (const operand of Array.from(operands)) await click(operand);
  expect(opened).toEqual(["headcount@1", "headcount@2"]);
  // What both compute is told once.
  expect(container.querySelectorAll(".group\\/call")).toHaveLength(1);
});

test("引用时传入的参数写在指标旁，分组列不重复说", () => {
  const uses = usesOf(
    use("events", "leavers", leavers, {
      bound_args: {
        group_by: { title: "分组维度", type: "dimensions", value: ["org_name"], param: "group_by" },
        year: { title: "离职年份", type: "year", value: 2024 },
        level: { title: "职级", type: "string", param: "level" },
      },
    }),
  );
  const reading = define([{ title: "离职人数", formula: leaf({ uses }, "events.value") }], {
    uses,
  });
  const notes = (params?: Record<string, unknown>) => {
    const { container } = render(<ReadingView reading={reading} params={params} />);
    const told = container.querySelector(".group\\/call > div")?.textContent;
    cleanup();
    return told;
  };
  expect(notes()).toBe("离职人数离职年份 = 2024职级 = 〈职级〉");
  expect(notes({ level: "P5" })).toBe("离职人数离职年份 = 2024职级 = P5");
});

test("退化的算式指明是哪一段，减法不说分子与分母", () => {
  const share = (by: { column: string; title: string }[]): Definition => {
    const uses = usesOf(
      use("grouped", "headcount", headcount, { by }),
      use("total", "headcount", headcount, { by: [], ...(by.length && { overall: true }) }),
    );
    const total = leaf({ uses }, "total.value");
    return define(
      [
        {
          title: "占比",
          formula: op(
            "/",
            leaf({ uses }, "grouped.value"),
            by.length ? { ...total, fp: "0000000000000001" } : total,
          ),
        },
      ],
      { uses },
    );
  };
  const degenerate = (reading: Definition) => {
    const { container } = render(<ReadingView reading={reading} />);
    const told = Array.from(container.querySelectorAll("[data-degenerate]"), (p) => p.textContent);
    cleanup();
    return told;
  };
  expect(degenerate(share([{ column: "org", title: "组织" }]))).toEqual([]);
  expect(degenerate(share([]))).toEqual(["当前未分组，分子与分母为同一计算结果"]);

  const { figures, rows: from } = attrition;
  const [a, b] = Object.keys(figures).map((key) => leaf({ figures }, key));
  const sum = (term: Parameters<typeof op>[1]) =>
    define([{ title: "合计", formula: term }], { figures, rows: Object.values(from) });
  expect(degenerate(sum(op("+", b!, op("-", a!, a!))))).toEqual([
    "「90 天内离职的人数 − 90 天内离职的人数」中相减的两项为同一计算结果",
  ]);
  expect(degenerate(sum(op("-", b!, b!)))).toEqual(["相减的两项为同一计算结果"]);
});

test("定义变了却沿用旧名的数，在算式里它自己的位置标明；引用内部的也认得出", () => {
  const kept = (reading: Definition, keptNames: string[]) => {
    const { container } = render(
      <ReadingView reading={reading} title="某指标" keptNames={new Set(keptNames)} />,
    );
    const marks = Array.from(container.querySelectorAll("[data-name-kept]"), (mark) => {
      expect(mark.textContent).toBe(KEPT);
      return mark.parentElement!.textContent;
    });
    cleanup();
    return marks;
  };
  expect(kept(attrition, ["summary.rate.numerator"])).toEqual([`90 天内离职的人数${KEPT}`]);
  expect(kept(attrition, ["value"])).toEqual([`90 天流失率${KEPT}`]);
  expect(kept(headcount, ["value", "summary.value"])).toEqual([`按员工编号去重计数${KEPT}`]);
  // The figure is known by its name at the call, and once more where the call is opened.
  expect(kept(turnover, ["events.summary.value"])).toEqual([
    `离职人数${KEPT}`,
    `按员工编号去重计数${KEPT}`,
  ]);
  expect(kept(turnover, ["elsewhere.summary.value"])).toEqual([]);
});

test("先汇总再统计的数，两层各说各的；只用来筛选结果的数也有出处", () => {
  const staff = headcount.rows.staff!;
  const grouped = rows("per_dept", [
    step("per_dept", { r: "group", by: [{ column: "dept", title: "部门" }], of: "staff" }),
  ]);
  const inner = {
    "per_dept.n": figure("部门人数", staff, { by: [{ column: "dept", title: "部门" }] }),
    "per_dept.leads": figure("主管人数", staff),
  };
  const figures = {
    ...inner,
    "avg.n": figure("平均部门人数", grouped, {
      fn: "avg",
      of: leaf({ figures: inner }, "per_dept.n"),
    }),
  };
  const reading = define([{ title: "平均部门人数", formula: leaf({ figures }, "avg.n") }], {
    figures,
    rows: [grouped, staff],
    result: [
      step("big", {
        r: "filter",
        where: op(">", leaf({ figures }, "per_dept.leads"), literal(3)),
      }),
    ],
  });
  const { container } = render(<ReadingView reading={reading} title="平均部门人数" />);
  expect(entries(container)).toEqual([
    ["统计方式", ["平均部门人数：部门人数取平均"]],
    ["处理规则", ["按部门汇总，每组一行"]],
    ["统计方式", ["部门人数：先按部门分组，按员工编号去重计数"]],
    ["数据来源", ["员工月末快照 · 观察月末"]],
    ["结果处理", ["仅保留 主管人数 > 3"]],
    ["统计方式", ["主管人数：按员工编号去重计数"]],
    ["数据来源", ["员工月末快照 · 观察月末"]],
  ]);
});

test("一张卡片多个指标时各占一段，默认只说算式与来源，点开才给全", async () => {
  const uses = usesOf(
    use("m_0", "rate", turnover, { title: "离职率", measure_title: "离职率" }),
    use("m_1", "m_0a1b2c3d", leavers, { status: "derived" }),
  );
  const reading = define(
    [
      { key: "rate", title: "离职率", formula: leaf({ uses }, "m_0.value") },
      { key: "leavers", title: "离职人数", formula: leaf({ uses }, "m_1.value") },
    ],
    { uses },
  );
  const { container } = render(<ReadingView reading={reading} title="离职总览" />);
  expect(container.querySelectorAll("[data-formula]").length).toBe(0);
  const rate = labelled(container, "离职率");
  expect(rate.textContent).toBe(
    "离职率离职人数（缺失时按 0 计算） ÷ 在职人数离职事件 · 年初至今、员工月末快照 · 观察月末组织归属按在职时点组织",
  );
  expect(labelled(container, "离职人数").textContent).toContain("基于官方派生");
  await click(button(rate, "离职率"));
  expect(formula(rate)).toBe("离职人数（缺失时按 0 计算） ÷ 在职人数");
});

test("可以定位步骤时每一项都带去处；引用的指标自己的步骤不属于这份配方", async () => {
  const jumps: string[] = [];
  const { container } = render(
    <ReadingView reading={turnover} title="离职率" onJumpStep={(at) => jumps.push(at)} />,
  );
  for (const jump of Array.from(container.querySelectorAll("button")).filter(
    (b) => b.textContent === "查看步骤",
  ))
    await click(jump);
  await click(container.querySelector('[title="查看对应的计算步骤"]')!);
  expect(jumps).toEqual(["events", "staff", "joined"]);
  expect(container.querySelectorAll('[title="查看对应的计算步骤"]')).toHaveLength(1);
  cleanup();
  const plain = render(<ReadingView reading={counted} onJumpStep={(at) => jumps.push(at)} />);
  await click(button(plain.container, "按员工编号去重计数"));
  expect(jumps.at(-1)).toBe("by_org");
});

test("局部指标显示为临时版且不作为可跳转的指标详情链接", async () => {
  const opened: object[] = [];
  const uses = usesOf(
    use("m_0", "local_deadbeef", leavers, {
      version: "local",
      local: true,
      status: "draft",
      title: "临时离职口径",
    }),
  );
  const reading = define(
    [{ key: "leavers", title: "临时离职口径", formula: leaf({ uses }, "m_0.value") }],
    { uses },
  );
  const { container } = render(
    <ReadingView reading={reading} onOpenMetric={(ref) => opened.push(ref)} />,
  );
  const toggle = exact(container, "临时离职口径");
  expect(toggle.getAttribute("title")).toBe("local_deadbeef 临时版");
  expect(container.textContent).toContain("探索草稿");
  await click(toggle);
  expect(opened).toEqual([]);
});
