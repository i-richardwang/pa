// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import { cleanup, render } from "./_dom.ts";
import {
  buildDefinition,
  checkDefinition,
  compileHybridUnit,
  defineCatalog,
  parseManifest,
  UnitRegistry,
  type AnalysisViewer,
} from "@pa/kernel";
import { type Definition, DefinitionSchema, directReadOf } from "@pa/kernel/protocol";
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
  const result = (keep: Parameters<typeof matched>[0], left_title?: string) => {
    const step = { ...matched(keep, "离职人数", "events"), ...(left_title && { left_title }) };
    const { container } = render(<ReadingView reading={{ ...turnover, result: [step] }} />);
    const told = entries(container).find(([term]) => term === "分组范围")![1];
    cleanup();
    return told;
  };
  expect(result("both")).toEqual(["与「离职人数」合并对齐，两侧都保留（按组织匹配）"]);
  expect(result("left")).toEqual(["关联「离职人数」（按组织匹配），仅保留左侧分组"]);
  expect(result("left", "在职人数")).toEqual(["仅保留「在职人数」中的分组（按组织匹配）"]);
  expect(result("both", "在职人数")).toEqual([
    "保留「在职人数」与「离职人数」全部分组（按组织匹配）",
  ]);
  expect(result("matched", "在职人数")).toEqual([
    "仅保留「在职人数」与「离职人数」共有的分组（按组织匹配）",
  ]);
  expect(result("present")).toEqual(["仅保留在「离职人数」中出现的分组（按组织匹配）"]);
  expect(result("absent")).toEqual(["剔除在「离职人数」中出现的分组（按组织匹配）"]);
});

test("引用的指标默认收起并展示说明或摘要，点开才展开完整口径，归属不同的收起后仍注明", async () => {
  const { container } = render(<ReadingView reading={turnover} title="离职率" />);
  expect(formula(container)).toBe("离职人数（缺失时按 0 计算） ÷ 在职人数");
  expect(container.querySelector("[data-formula] button")).toBeNull();
  const events = exact(container, "离职人数");
  expect(events.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".group\\/call")?.textContent).toBe(
    "离职人数离职事件 · 年初至今组织归属按离职时点组织",
  );
  await click(events);
  expect(events.getAttribute("aria-expanded")).toBe("true");
  const panel = document.getElementById(events.getAttribute("aria-controls")!)!;
  expect(entries(panel)).toEqual([
    ["统计方式", ["按员工编号去重计数"]],
    ["数据来源", ["离职事件 · 年初至今"]],
    ["组织归属", ["离职时点组织"]],
  ]);
  await click(events);
  expect(events.getAttribute("aria-expanded")).toBe("false");
});

test("引用的指标自带业务说明时收起态直接展示说明，不再重复票据已给出的单位", () => {
  const uses = usesOf(
    use("events", "leavers", leavers, { description: "当年累计离职的正式员工人数。" }),
    use("staff", "headcount", headcount, { description: "观察月末在职的正式员工人数。" }),
  );
  const eventsRows = rows("events", [
    step("events", { r: "group", by: [{ column: "org", title: "组织" }] }),
  ]);
  const staffRows = rows("staff", [
    step("staff", { r: "group", by: [{ column: "org", title: "组织" }] }),
  ]);
  const ratio = define(
    [
      {
        title: "离职率",
        value_unit: "percent",
        formula: op(
          "/",
          op("matched", leaf({ uses }, "events.value")),
          leaf({ uses }, "staff.value"),
        ),
        plain_uses: ["events.value"],
      },
    ],
    {
      uses,
      rows: [eventsRows, staffRows],
      result: [
        step("joined", {
          r: "match",
          keep: "left",
          with: "events",
          left_title: "在职人数",
          target_title: "离职人数",
          on: [[column("组织", "org"), column("组织", "org")]],
        }),
      ],
      org_context: "在职时点组织",
    },
  );
  const { container } = render(<ReadingView reading={ratio} title="离职率" summarized />);
  expect(formula(container)).toBe("离职人数 ÷ 在职人数");
  expect(entries(container).filter(([term]) => term === "数值单位")).toEqual([]);
  expect(container.textContent).toContain("当年累计离职的正式员工人数。");
  expect(container.textContent).toContain("观察月末在职的正式员工人数。");
  cleanup();

  // Restricted direct call without `plain_uses` keeps `对应记录的` prefix and surfaces the right-side limit.
  const topEvents = rows("top_events", [
    step("events", { r: "group", by: [{ column: "org", title: "组织" }] }),
    step("lim", {
      r: "limit",
      limit: 1,
      order: [{ term: column("离职人数", "n"), direction: "desc" }],
    }),
  ]);
  const restrictedRatio: Definition = {
    ...ratio,
    measures: [{ ...ratio.measures[0]!, plain_uses: undefined }],
    rows: { ...ratio.rows, top_events: topEvents },
    result: [
      step("joined", {
        r: "match",
        keep: "left",
        with: "top_events",
        left_title: "在职人数",
        target_title: "离职人数",
        on: [[column("组织", "org"), column("组织", "org")]],
      }),
    ],
  };
  const restrictedView = render(
    <ReadingView reading={restrictedRatio} title="离职率" summarized />,
  );
  expect(formula(restrictedView.container)).toBe("对应记录的离职人数 ÷ 在职人数");
  expect(entries(restrictedView.container).find(([t]) => t === "分组范围")?.[1]).toEqual([
    "仅保留「在职人数」中的分组（按组织匹配）",
    "按组织汇总，每组一行",
    "按离职人数降序取前 1 条",
  ]);
});

test("引用的指标有去处时点名称即打开那个版本，展开由旁边的按钮负责", async () => {
  const opened: object[] = [];
  const { container } = render(
    <ReadingView reading={turnover} title="离职率" onOpenMetric={(ref) => opened.push(ref)} />,
  );
  await click(exact(container.querySelector("[data-formula]")!, "离职人数"));
  expect(opened).toEqual([{ id: "leavers", version: "2", title: "离职人数" }]);
  await click(labelled(container, "展开「离职人数」的口径"));
  expect(labelled(container, "收起「离职人数」的口径")).toBeDefined();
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
      grouping: { value: ["org_name"], forwarded: true },
      bound_args: {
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

test("定义变了却沿用旧名的数，在算式里它自己的位置标明；引用内部的也认得出", async () => {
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
  // The figure is flagged at the call even when collapsed, and again once the call is opened.
  expect(kept(turnover, ["events.summary.value"])).toEqual([`离职人数${KEPT}`]);
  const opened = render(
    <ReadingView reading={turnover} title="某指标" keptNames={new Set(["events.summary.value"])} />,
  );
  await click(exact(opened.container, "离职人数"));
  expect(
    Array.from(
      opened.container.querySelectorAll("[data-name-kept]"),
      (mark) => mark.parentElement!.textContent,
    ),
  ).toEqual([`离职人数${KEPT}`, `按员工编号去重计数${KEPT}`]);
  cleanup();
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

test("结果步骤与关联交错时保持原顺序，并保留关联右侧限制", () => {
  const top1 = step("lim", {
    r: "limit",
    limit: 1,
    order: [{ term: column("人数", "n"), direction: "desc" }],
  });
  const rightRows = rows("right_limited", [
    step("g", { r: "group", by: [{ column: "org", title: "组织" }] }),
    step("rf", { r: "filter", where: op(">", column("人数", "n"), literal(1)) }),
  ]);
  const full = { ...matched("both", "员工月末快照", "right_limited"), left_title: "员工月末快照" };

  const before = render(
    <ReadingView
      reading={{
        ...headcount,
        rows: { ...headcount.rows, right_limited: rightRows },
        result: [top1, full],
      }}
    />,
  );
  expect(entries(before.container).filter(([t]) => t === "分组范围" || t === "结果处理")).toEqual([
    [
      "结果处理",
      [
        "按人数降序取前 1 条",
        "保留两侧全部分组（按组织匹配）",
        "按组织汇总，每组一行",
        "仅保留 人数 > 1",
      ],
    ],
  ]);
  cleanup();

  const after = render(
    <ReadingView
      reading={{
        ...headcount,
        rows: { ...headcount.rows, right_limited: rightRows },
        result: [full, top1],
      }}
    />,
  );
  expect(entries(after.container).filter(([t]) => t === "分组范围" || t === "结果处理")).toEqual([
    ["分组范围", ["保留两侧全部分组（按组织匹配）", "按组织汇总，每组一行", "仅保留 人数 > 1"]],
    ["结果处理", ["按人数降序取前 1 条"]],
  ]);
});

test("嵌套分支筛选、去重模式、多源默认范围与单源多分支时点都不丢失", () => {
  const scopeA = op("=", column("类型", "t"), literal("A"));
  const scopeB = op("=", column("状态", "st"), literal("有效"));
  const hi = rows("hi", [
    read("s1", "员工月末快照", "观察月末", scopeA),
    step("f1", { r: "filter", where: op("=", column("职级", "lvl"), literal("高级")) }),
  ]);
  const mid = rows("mid", [
    read("s2", "员工月末快照", "观察月末", scopeA),
    step("f2", { r: "filter", where: op("=", column("职级", "lvl"), literal("中级")) }),
  ]);
  const low = rows("low", [
    read("s3", "员工月末快照", "观察月末", scopeA),
    step("f3", { r: "filter", where: op("=", column("职级", "lvl"), literal("初级")) }),
  ]);
  // Nested union `(高级 ∪ 中级) ∪ (高级 ∪ 初级)` must never promote `高级` to a global condition.
  const u1 = rows("u1", [step("u1", { r: "union", mode: "all", rows: ["hi", "mid"] })]);
  const u2 = rows("u2", [step("u2", { r: "union", mode: "all", rows: ["hi", "low"] })]);
  const unionDistinct = rows("u", [
    step("u", { r: "union", mode: "distinct", rows: ["u1", "u2"] }),
  ]);
  const figs = { n: figure("人数", unionDistinct) };
  const def = define([{ title: "人数", formula: leaf({ figures: figs }, "n") }], {
    figures: figs,
    rows: [unionDistinct, u1, u2, hi, mid, low],
  });
  // A union has no lone top-level read (`directReadOf` is undefined), so every branch keeps its time & scope.
  expect(directReadOf(def)).toBeUndefined();
  const { container } = render(<ReadingView reading={def} title="人数" />);
  expect(entries(container)).toEqual([
    ["统计方式", ["按员工编号去重计数"]],
    [
      "处理规则",
      [
        "合并 2 个分支并去除重复记录",
        "合并 2 个分支",
        "读取「员工月末快照」观察月末，仅含 类型 = A",
        "仅保留 职级 = 高级",
        "读取「员工月末快照」观察月末，仅含 类型 = A",
        "仅保留 职级 = 中级",
        "合并 2 个分支",
        "读取「员工月末快照」观察月末，仅含 类型 = A",
        "仅保留 职级 = 高级",
        "读取「员工月末快照」观察月末，仅含 类型 = A",
        "仅保留 职级 = 初级",
      ],
    ],
  ]);
  cleanup();

  // Direct single-source metric omits duplicate `数据来源` when `shownRead` matches its exact `directReadOf`.
  const directRead = directReadOf(headcount);
  expect(directRead).toBeDefined();
  const deduped = render(
    <ReadingView reading={headcount} title="在职人数" shownRead={directRead} />,
  );
  expect(entries(deduped.container).find(([t]) => t === "数据来源")).toBeUndefined();
  cleanup();

  // Differing default scopes stay explicitly attached to their own branch reads.
  const other = rows("b3", [read("s4", "离职事件", "年初至今", scopeB)]);
  const unionAll = rows("u3", [step("u3", { r: "union", mode: "all", rows: ["hi", "b3"] })]);
  const figs2 = { n: figure("人数", unionAll) };
  const def2 = define([{ title: "人数", formula: leaf({ figures: figs2 }, "n") }], {
    figures: figs2,
    rows: [unionAll, hi, other],
  });
  const second = render(<ReadingView reading={def2} title="人数" />);
  expect(entries(second.container).find(([t]) => t === "处理规则")?.[1]).toEqual([
    "合并 2 个分支",
    "读取「员工月末快照」观察月末，仅含 类型 = A",
    "仅保留 职级 = 高级",
    "读取「离职事件」年初至今，仅含 状态 = 有效",
  ]);
});

test("半关联与反关联语义清晰、聚合后合并分支与未渲染右侧聚合的条件都不丢失", () => {
  // 1. Row-level semi_join (`present`) vs anti_join (`absent`) stay clearly distinct.
  const rightHi = rows("right_hi", [
    read("sr", "员工月末快照", "观察月末"),
    step("fr", { r: "filter", where: op("=", column("职级", "lvl"), literal("高级")) }),
  ]);
  for (const [keep, expected] of [
    ["present", "仅保留在「员工月末快照」中出现的记录（按员工编号匹配）"],
    ["absent", "剔除在「员工月末快照」中出现的记录（按员工编号匹配）"],
  ] as const) {
    const main = rows("main", [
      read("sl", "员工月末快照", "观察月末"),
      step("m", {
        r: "match",
        keep,
        with: "right_hi",
        target_title: "员工月末快照",
        on: [[EMPLOYEE, EMPLOYEE]],
      }),
    ]);
    const figs = { n: figure("人数", main) };
    const def = define([{ title: "人数", formula: leaf({ figures: figs }, "n") }], {
      figures: figs,
      rows: [main, rightHi],
    });
    const { container } = render(<ReadingView reading={def} title="人数" />);
    expect(entries(container).find(([t]) => t === "处理规则")?.[1]).toEqual([
      expected,
      "读取「员工月末快照」观察月末",
      "仅保留 职级 = 高级",
    ]);
    cleanup();
  }

  // 2. Post-aggregation UNION preserves branch position, identity, and which branch has filters.
  const seniorRows = rows("senior", [read("ss", "资深名单", "观察月末")]);
  const unionFigs = {
    ...headcount.figures,
    "senior_agg.n": figure("资深人数", seniorRows, {
      site: { step: "senior_agg", title: "资深人数" },
    }),
  };
  const activeFiltered = rows("b_active_f", [
    step("summary", { r: "group", by: [{ column: "org", title: "组织" }], of: "staff" }),
    step("fa", { r: "filter", where: op("=", column("组织", "org"), literal("A")) }),
  ]);
  const activePlain = rows("b_active", [
    step("summary", { r: "group", by: [{ column: "org", title: "组织" }], of: "staff" }),
  ]);
  const seniorFiltered = rows("b_senior_f", [
    step("senior_agg", { r: "group", by: [{ column: "org", title: "组织" }], of: "senior" }),
    step("fs", { r: "filter", where: op("=", column("组织", "org"), literal("A")) }),
  ]);
  const seniorPlain = rows("b_senior", [
    step("senior_agg", { r: "group", by: [{ column: "org", title: "组织" }], of: "senior" }),
  ]);
  const unionFormula = op(
    "union",
    leaf({ figures: unionFigs }, "summary.value"),
    leaf({ figures: unionFigs }, "senior_agg.n"),
  );
  const postUnionA = render(
    <ReadingView
      reading={define([{ title: "合并人数", formula: unionFormula }], {
        figures: unionFigs,
        rows: [headcount.rows.staff!, seniorRows, activeFiltered, seniorPlain],
        result: [step("pu", { r: "union", mode: "all", rows: ["b_active_f", "b_senior"] })],
      })}
    />,
  );
  const linesA = entries(postUnionA.container).find(([t]) => t === "结果处理")?.[1];
  expect(linesA).toEqual([
    "合并 2 个分支",
    "按组织汇总，每组一行",
    "基于「在职人数」的数据",
    "仅保留 组织 = A",
    "按组织汇总，每组一行",
    "基于「资深人数」的数据",
  ]);
  cleanup();

  const postUnionB = render(
    <ReadingView
      reading={define([{ title: "合并人数", formula: unionFormula }], {
        figures: unionFigs,
        rows: [headcount.rows.staff!, seniorRows, activePlain, seniorFiltered],
        result: [step("pu", { r: "union", mode: "all", rows: ["b_active", "b_senior_f"] })],
      })}
    />,
  );
  const linesB = entries(postUnionB.container).find(([t]) => t === "结果处理")?.[1];
  expect(linesB).not.toEqual(linesA);
  expect(linesB).toEqual([
    "合并 2 个分支",
    "按组织汇总，每组一行",
    "基于「在职人数」的数据",
    "按组织汇总，每组一行",
    "基于「资深人数」的数据",
    "仅保留 组织 = A",
  ]);
  cleanup();

  // 3. Nested result filter referencing a real `figure` surfaces its condition, grain, nested fields, and survival time.
  const seniorFlag = field("senior_flag", op("in", column("职级", "lvl"), literal("P6")));
  const promoRows = rows(
    "promo_rows",
    [
      read("ev", "晋升事件", "年初至今"),
      step("surv", {
        r: "survival",
        source: "employment_survival",
        target_title: "员工存续记录",
        time: "at(clock)",
        time_label: "上月末",
        on: [[EMPLOYEE, EMPLOYEE]],
      }),
      step("sf", { r: "filter", where: op("=", seniorFlag, literal(1)) }),
    ],
    {
      fields: {
        senior_flag: {
          fp: seniorFlag.fp,
          site: { step: "flag" },
          title: "资深标记",
          term: op("in", column("职级", "lvl"), literal("P6")),
        },
      },
    },
  );
  const promoFig = figure("晋升人数", promoRows, {
    where: op("=", column("晋升后职级", "to_lvl"), literal("P5")),
  });
  const promoFigs = { ...headcount.figures, "right.promo": promoFig };
  const rightAgg = rows("right_agg", [
    step("rg", {
      r: "group",
      by: [
        { column: "org", title: "组织" },
        { column: "dept", title: "部门" },
      ],
      of: "promo_rows",
    }),
    step("rf", {
      r: "filter",
      where: op(">", leaf({ figures: promoFigs }, "right.promo"), literal(3)),
    }),
  ]);
  const semiDef: Definition = {
    ...headcount,
    figures: promoFigs,
    rows: { ...headcount.rows, promo_rows: promoRows, right_agg: rightAgg },
    result: [matched("present", "晋升事件", "right_agg")],
  };
  const semiView = render(<ReadingView reading={semiDef} />);
  expect(entries(semiView.container).find(([t]) => t === "分组范围")?.[1]).toEqual([
    "仅保留在「晋升事件」中出现的分组（按组织匹配）",
    "按组织、部门汇总，每组一行",
    "基于「晋升人数」的数据",
    "仅保留 晋升人数 > 3",
  ]);
  // The nested figure's own `where`, `survival` time, and computed field are surfaced cleanly.
  expect(semiView.container.textContent).toContain("晋升后职级 = P5");
  expect(semiView.container.textContent).toContain("上月末");
  expect(semiView.container.textContent).toContain("资深标记");
  cleanup();

  // 4. Nested computed fields directly inside a row-level semi-join remain expandable.
  const rightWithField = rows(
    "right_field",
    [
      read("sr", "员工月末快照", "观察月末"),
      step("sf", { r: "filter", where: op("=", seniorFlag, literal(1)) }),
    ],
    {
      fields: {
        senior_flag: {
          fp: seniorFlag.fp,
          site: { step: "flag" },
          title: "资深标记",
          term: op("in", column("职级", "lvl"), literal("P6")),
        },
      },
    },
  );
  const mainWithField = rows("main_field", [
    read("sl", "员工月末快照", "观察月末"),
    step("m", {
      r: "match",
      keep: "present",
      with: "right_field",
      target_title: "员工月末快照",
      on: [[EMPLOYEE, EMPLOYEE]],
    }),
  ]);
  const fieldFigs = { n: figure("人数", mainWithField) };
  const fieldDef = define([{ title: "人数", formula: leaf({ figures: fieldFigs }, "n") }], {
    figures: fieldFigs,
    rows: [mainWithField, rightWithField],
  });
  const fieldView = render(<ReadingView reading={fieldDef} title="人数" />);
  expect(labelled(fieldView.container, "展开计算字段的算法").textContent).toBe("资深标记");
  cleanup();

  // 5. Shared-source UNION branch without a title never borrows another aggregate's title.
  const sharedRaw = headcount.rows.staff!;
  const sharedFigs = {
    "agg1.n": figure(undefined, sharedRaw, { site: { step: "agg1" } }),
    "agg2.n": figure("资深人数", sharedRaw, {
      site: { step: "agg2", title: "资深人数" },
      where: op("=", column("职级", "lvl"), literal("P6")),
    }),
  };
  const b1Shared = rows("b1_shared", [
    step("agg1", { r: "group", by: [{ column: "org", title: "组织" }], of: "staff" }),
    step("f_org", { r: "filter", where: op("=", column("组织", "org"), literal("A")) }),
  ]);
  const b2Shared = rows("b2_shared", [
    step("agg2", { r: "group", by: [{ column: "org", title: "组织" }], of: "staff" }),
  ]);
  const sharedUnionView = render(
    <ReadingView
      reading={define(
        [
          {
            title: "人数",
            formula: op(
              "union",
              leaf({ figures: sharedFigs }, "agg1.n"),
              leaf({ figures: sharedFigs }, "agg2.n"),
            ),
          },
        ],
        {
          figures: sharedFigs,
          rows: [sharedRaw, b1Shared, b2Shared],
          result: [step("u_shared", { r: "union", mode: "all", rows: ["b1_shared", "b2_shared"] })],
        },
      )}
    />,
  );
  const sharedLines = entries(sharedUnionView.container).find(([t]) => t === "结果处理")?.[1] ?? [];
  expect(sharedLines).toEqual([
    "合并 2 个分支",
    "按组织汇总，每组一行",
    "仅保留 组织 = A",
    "按组织汇总，每组一行",
  ]);
  cleanup();

  // 6. Re-aggregating after a semi-join still surfaces the nested figure's `where` condition.
  const reAggRows = rows("re_agg", [
    step("rg_outer", { r: "group", by: [{ column: "org", title: "组织" }], of: "staff" }),
    matched("present", "晋升事件", "right_agg"),
  ]);
  const reAggFigs = {
    ...promoFigs,
    "sum.total": figure("汇总人数", reAggRows, {
      fn: "sum",
      of: leaf({ figures: promoFigs }, "summary.value"),
    }),
  };
  const reAggDef = define(
    [{ title: "汇总人数", formula: leaf({ figures: reAggFigs }, "sum.total") }],
    {
      figures: reAggFigs,
      rows: [headcount.rows.staff!, promoRows, rightAgg, reAggRows],
    },
  );
  const reAggView = render(<ReadingView reading={reAggDef} title="汇总人数" />);
  expect(reAggView.container.textContent).toContain("晋升后职级 = P5");
  cleanup();

  // 7. Deep chained shared full-join DAG renders in linear DOM size without exponential blowup.
  const dagRows = [headcount.rows.staff!];
  let prevId = "j0";
  dagRows.push(
    rows(prevId, [
      step("g0", { r: "group", by: [{ column: "org", title: "组织" }], of: "staff" }),
      step("m0", {
        r: "match",
        keep: "both",
        with: "staff",
        left_title: "员工月末快照",
        target_title: "员工月末快照",
        on: [[column("组织", "org"), column("组织", "org")]],
      }),
    ]),
  );
  for (let i = 1; i <= 14; i++) {
    const id = `j${i}`;
    dagRows.push(
      rows(id, [
        step(`m${i}`, {
          r: "match",
          keep: "both",
          with: prevId,
          left_title: "员工月末快照",
          target_title: "员工月末快照",
          on: [[column("组织", "org"), column("组织", "org")]],
        }),
      ]),
    );
    prevId = id;
  }
  const dagView = render(
    <ReadingView
      reading={{
        ...headcount,
        rows: Object.fromEntries(dagRows.map((r) => [r.id, r])),
        result: [
          step("m_top", {
            r: "match",
            keep: "both",
            with: prevId,
            left_title: "员工月末快照",
            target_title: "员工月末快照",
            on: [[column("组织", "org"), column("组织", "org")]],
          }),
          step("m_dup", {
            r: "match",
            keep: "both",
            with: prevId,
            left_title: "员工月末快照",
            target_title: "员工月末快照",
            on: [[column("组织", "org"), column("组织", "org")]],
          }),
        ],
      }}
    />,
  );
  expect(dagView.container.querySelectorAll("p").length).toBeLessThan(80);
  expect(dagView.container.textContent).toContain("分支 #1");
  expect(dagView.container.textContent).toContain("同分支 #1");
});

test("真实编译链路到 ReadingView 端到端验证：公式化简、共享子图编号、二次汇总与同名关联消歧", () => {
  const catalog = defineCatalog({
    sources: {
      staff_snapshot: {
        id: "staff_snapshot",
        title: "员工月末快照",
        role: "entity_state",
        table_ref: "staff_snapshot.parquet",
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "snapshot_month",
        time_grain: "month",
        org_scope: {
          org_column: "org_name",
          dept_id_column: "department_id",
          dept_path_column: "dept_path",
          context_label: "月末快照组织",
        },
        columns: {
          snapshot_month: { scalar: "date", title: "快照月份" },
          employee_id: {
            scalar: "string",
            title: "员工编号",
            identity: { entity: "employee", class: "entity_key", person_entity: true },
          },
          org_name: { scalar: "string", title: "组织" },
          department_id: { scalar: "string", title: "部门" },
          dept_path: { scalar: "string", title: "部门路径" },
          job_level: { scalar: "string", title: "职级" },
        },
      },
    },
  });
  const manifest = parseManifest({
    schema_version: 3,
    vintage: "20261215T080000Z",
    published_at: "2026-12-15T08:00:00Z",
    watermarks: { staff_snapshot: "2026-12" },
    files: {},
  });
  const viewer: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "test_viewer",
    org_clauses: [],
    sources: "all",
  };
  const registry = new UnitRegistry();
  const scan = { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" };
  const people = { op: "count_distinct", column: "employee_id" };
  const byOrg = { op: "aggregate", by: ["org_name"] };
  const register = (spec: Record<string, unknown>) => {
    const u = compileHybridUnit({ space: "certified", status: "certified", ...spec });
    registry.register(u);
    return u;
  };
  const buildAndRender = (spec: Record<string, unknown>) => {
    const unit = compileHybridUnit(spec);
    const checked = checkDefinition({ catalog, manifest, registry, viewer, unit });
    if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
    const def = DefinitionSchema.parse(buildDefinition(checked.checked));
    const rendered = render(<ReadingView reading={def} title={unit.title} />);
    const html = rendered.container.innerHTML;
    const text = rendered.container.textContent ?? "";
    const paragraphs = rendered.container.querySelectorAll("p").length;
    const form = formula(rendered.container);
    const ents = entries(rendered.container);
    cleanup();
    return { def, html, text, paragraphs, formula: form, entries: ents };
  };

  register({
    id: "tier_high",
    title: "分层人数",
    description: "高职级人数。",
    steps: [
      scan,
      { id: "f", op: "filter", from: "raw", where: "job_level = 'P6'" },
      { ...byOrg, id: "agg", from: "f", measures: { n: { ...people, title: "分层人数" } } },
    ],
  });
  register({
    id: "tier_low",
    title: "分层人数",
    description: "低职级人数。",
    steps: [
      scan,
      { id: "f", op: "filter", from: "raw", where: "job_level = 'P4'" },
      { ...byOrg, id: "agg", from: "f", measures: { n: { ...people, title: "分层人数" } } },
    ],
  });
  register({
    id: "all_zero",
    title: "全员人数",
    description: "观察月末在职全员人数。",
    steps: [
      scan,
      { ...byOrg, id: "agg", from: "raw", measures: { n: { ...people, title: "全员人数" } } },
      { id: "d", op: "derive", from: "agg", cols: { z: "coalesce(n, 0)" } },
      { id: "out", op: "select", from: "d", cols: ["org_name", "z"] },
    ],
  });
  register({
    id: "hc_top1",
    title: "在职人数",
    description: "榜首组织在职人数。",
    steps: [
      scan,
      { ...byOrg, id: "agg", from: "raw", measures: { n: { ...people, title: "在职人数" } } },
      { id: "top1", op: "sort_limit", from: "agg", order: ["n desc"], limit: 1 },
    ],
  });
  register({
    id: "hc_all",
    title: "在职人数",
    description: "全部组织在职人数。",
    steps: [
      scan,
      { ...byOrg, id: "agg", from: "raw", measures: { n: { ...people, title: "在职人数" } } },
    ],
  });

  // 1. Direct unmodified coalesced call omits `对应记录的`; `(high LEFT JOIN all) FULL JOIN low` keeps it.
  const plainRatio = buildAndRender({
    id: "plain_ratio",
    title: "占比",
    steps: [
      { id: "hi", op: "call", unit_id: "tier_high", version: "1" },
      { id: "all", op: "call", unit_id: "all_zero", version: "1" },
      { id: "j", op: "left_join", left: "hi", right: "all", on: ["org_name"] },
      { id: "d", op: "derive", from: "j", cols: { r: "safe_div(z, n)" } },
      { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
    ],
  });
  expect(plainRatio.formula).toBe("全员人数 ÷ 分层人数");

  const chainedRatio = buildAndRender({
    id: "chained_ratio",
    title: "级联占比",
    steps: [
      { id: "hi", op: "call", unit_id: "tier_high", version: "1" },
      { id: "all", op: "call", unit_id: "all_zero", version: "1" },
      { id: "lo", op: "call", unit_id: "tier_low", version: "1" },
      { id: "lj", op: "left_join", left: "hi", right: "all", on: ["org_name"] },
      { id: "fj", op: "full_join", left: "lj", right: "lo", on: ["org_name"], right_prefix: "l_" },
      { id: "d", op: "derive", from: "fj", cols: { r: "safe_div(z, l_n)" } },
      { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
    ],
  });
  expect(chainedRatio.formula).toBe("对应记录的全员人数 ÷ 分层人数（tier_low）");

  // 2. Swapping two same-named metrics in LEFT JOIN renders distinct `分组范围`.
  const swapLeft = (leftId: "tier_high" | "tier_low", rightId: "tier_high" | "tier_low") =>
    buildAndRender({
      id: `swap_${leftId}`,
      title: "分层比",
      steps: [
        { id: "l", op: "call", unit_id: leftId, version: "1" },
        { id: "r", op: "call", unit_id: rightId, version: "1" },
        { id: "j", op: "left_join", left: "l", right: "r", on: ["org_name"], right_prefix: "r_" },
        { id: "d", op: "derive", from: "j", cols: { ratio: "safe_div(n, r_n)" } },
        { id: "out", op: "select", from: "d", cols: ["org_name", "ratio"] },
      ],
    });
  const swapA = swapLeft("tier_high", "tier_low");
  const swapB = swapLeft("tier_low", "tier_high");
  expect(swapA.entries.find(([t]) => t === "分组范围")?.[1]).toEqual([
    "仅保留「分层人数（tier_high）」中的分组（按组织匹配）",
  ]);
  expect(swapB.entries.find(([t]) => t === "分组范围")?.[1]).toEqual([
    "仅保留「分层人数（tier_low）」中的分组（按组织匹配）",
  ]);

  // 3. UNION ALL of same-fp calls (`hc_all`, `hc_top1`) keeps `hc_top1` visible in rendered uses and branches.
  const unionSameFpCalls = buildAndRender({
    id: "union_same_fp_calls",
    title: "合并人数",
    steps: [
      { id: "a", op: "call", unit_id: "hc_all", version: "1" },
      { id: "b", op: "call", unit_id: "hc_top1", version: "1" },
      { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
    ],
  });
  expect(unionSameFpCalls.text).toContain("全部组织在职人数。");
  expect(unionSameFpCalls.text).toContain("榜首组织在职人数。");
  expect(unionSameFpCalls.text).toContain("在职人数（hc_all）");
  expect(unionSameFpCalls.text).toContain("在职人数（hc_top1）");

  // 4. Shared non-leaf DAG subgraphs in `UNION ALL(A, B, A)` vs `(A, B, B)` render distinct numbered references.
  const unionSubgraphs = (third: "s_a" | "s_b") =>
    buildAndRender({
      id: `u_${third}`,
      title: "重复分支计数",
      steps: [
        scan,
        { id: "p6", op: "filter", from: "raw", where: "job_level = 'P6'" },
        { id: "p4", op: "filter", from: "raw", where: "job_level = 'P4'" },
        { id: "sub_a", op: "semi_join", left: "raw", right: "p6", on: ["employee_id"] },
        { id: "sub_b", op: "semi_join", left: "raw", right: "p4", on: ["employee_id"] },
        { id: "s_a", op: "select", from: "sub_a", cols: ["org_name", "employee_id"] },
        { id: "s_b", op: "select", from: "sub_b", cols: ["org_name", "employee_id"] },
        { id: "u", op: "union", inputs: ["s_a", "s_b", third], mode: "all" },
        { ...byOrg, id: "agg", from: "u", measures: { n: { op: "count", title: "记录数" } } },
      ],
    });
  const uABA = unionSubgraphs("s_a");
  const uABB = unionSubgraphs("s_b");
  expect(uABA.html).not.toBe(uABB.html);
  expect(uABA.text).toContain("分支 #1");
  expect(uABA.text).toContain("同分支 #1");
  expect(plainRatio.text).not.toContain("分支 #");

  // 5. Re-aggregated UNION (`SUM` and `COUNT(*)`) both distinguish whether branch 3 is `全员` or `资深`.
  const reAggUnion = (thirdFrom: "agg_all" | "agg_hi", countOnly: boolean) =>
    buildAndRender({
      id: `reagg_${thirdFrom}_${countOnly ? "cnt" : "sum"}`,
      title: "二次汇总",
      steps: [
        scan,
        { id: "hi_raw", op: "filter", from: "raw", where: "job_level = 'P6'" },
        { ...byOrg, id: "agg_all", from: "raw", measures: { n: { ...people, title: "全员人数" } } },
        {
          ...byOrg,
          id: "agg_hi",
          from: "hi_raw",
          measures: { n: { ...people, title: "资深人数" } },
        },
        { id: "f1", op: "filter", from: "agg_all", where: "n > 0" },
        { id: "f2", op: "filter", from: "agg_hi", where: "n > 0" },
        { id: "f3", op: "filter", from: thirdFrom, where: "org_name = 'A'" },
        { id: "u", op: "union", inputs: ["f1", "f2", "f3"], mode: "all" },
        {
          id: "sum",
          op: "aggregate",
          from: "u",
          by: [],
          measures: countOnly
            ? { total: { op: "count", title: "分组行数" } }
            : { total: { op: "sum", column: "n", title: "总人数" } },
        },
      ],
    });
  const rAll = reAggUnion("agg_all", false);
  const rHi = reAggUnion("agg_hi", false);
  expect(rAll.html).not.toBe(rHi.html);
  expect(rAll.text).toContain("各分支的全员人数、资深人数、全员人数求和");
  expect(rHi.text).toContain("各分支的全员人数、资深人数、资深人数求和");
  const cAll = reAggUnion("agg_all", true);
  const cHi = reAggUnion("agg_hi", true);
  expect(cAll.html).not.toBe(cHi.html);

  // 6. Real 14-layer chained self-full-join renders in linear size (never exponential).
  const dagSteps: object[] = [
    scan,
    { ...byOrg, id: "a0", from: "raw", measures: { n: { ...people, title: "人数" } } },
  ];
  for (let i = 1; i <= 14; i++) {
    const prev = i === 1 ? "a0" : `p${i - 1}`;
    dagSteps.push(
      {
        id: `j${i}`,
        op: "full_join",
        left: prev,
        right: prev,
        on: ["org_name"],
        right_prefix: `r${i}_`,
      },
      { id: `p${i}`, op: "select", from: `j${i}`, cols: ["org_name", "n"] },
    );
  }
  const deepDag = buildAndRender({ id: "deep_dag", title: "多层关联", steps: dagSteps });
  expect(deepDag.paragraphs).toBeLessThan(300);
  expect(deepDag.html.length).toBeLessThan(40_000);
  expect(deepDag.text).toContain("分支 #1");
  expect(deepDag.text).toContain("同分支 #1");

  // 7. Distinct left-cohort scopes over the same right-hand measure (`X` vs `Y`) keep distinct
  //    identities, labels, and expandable entries even through nested wrappers and `UNION ALL`.
  register({
    id: "high_org_all",
    title: "高职级所在组织全员人数",
    description: "仅统计有高职级员工的组织的全员人数。",
    steps: [
      { id: "hi", op: "call", unit_id: "tier_high", version: "1" },
      { id: "all", op: "call", unit_id: "hc_all", version: "1" },
      { id: "j", op: "left_join", left: "hi", right: "all", on: ["org_name"], right_prefix: "a_" },
      { id: "out", op: "select", from: "j", cols: ["org_name", "a_n as n"] },
    ],
  });
  register({
    id: "low_org_all",
    title: "低职级所在组织全员人数",
    description: "仅统计有低职级员工的组织的全员人数。",
    steps: [
      { id: "lo", op: "call", unit_id: "tier_low", version: "1" },
      { id: "all", op: "call", unit_id: "hc_all", version: "1" },
      { id: "j", op: "left_join", left: "lo", right: "all", on: ["org_name"], right_prefix: "a_" },
      { id: "out", op: "select", from: "j", cols: ["org_name", "a_n as n"] },
    ],
  });
  register({
    id: "wrap_high_org_all",
    title: "封装高职级所在组织全员",
    steps: [{ id: "inner", op: "call", unit_id: "high_org_all", version: "1" }],
  });
  register({
    id: "wrap_low_org_all",
    title: "封装低职级所在组织全员",
    steps: [{ id: "inner", op: "call", unit_id: "low_org_all", version: "1" }],
  });
  const unionLeftScopes = (third: "x" | "y", wrapped: boolean) =>
    buildAndRender({
      id: `union_scope_${third}_${wrapped ? "w" : "d"}`,
      title: "范围合并计数",
      steps: [
        {
          id: "x",
          op: "call",
          unit_id: wrapped ? "wrap_high_org_all" : "high_org_all",
          version: "1",
        },
        {
          id: "y",
          op: "call",
          unit_id: wrapped ? "wrap_low_org_all" : "low_org_all",
          version: "1",
        },
        { id: "u", op: "union", inputs: ["x", "y", third], mode: "all" },
        {
          id: "cnt",
          op: "aggregate",
          from: "u",
          by: [],
          measures: { total: { op: "count", title: "记录数" } },
        },
      ],
    });
  for (const wrapped of [false, true]) {
    const ux = unionLeftScopes("x", wrapped);
    const uy = unionLeftScopes("y", wrapped);
    expect(ux.html).not.toBe(uy.html);
    expect(ux.text).toContain(wrapped ? "封装高职级所在组织全员" : "高职级所在组织全员人数");
    expect(ux.text).toContain(wrapped ? "封装低职级所在组织全员" : "低职级所在组织全员人数");
  }

  // 8. 14-layer shared UNION DAG stays strictly bounded in both formula and steps.
  const unionDagSteps: object[] = [
    { id: "a", op: "call", unit_id: "tier_high", version: "1" },
    { id: "b", op: "call", unit_id: "tier_low", version: "1" },
    { id: "u0", op: "union", inputs: ["a", "b"], mode: "all" },
  ];
  for (let i = 1; i <= 14; i++) {
    unionDagSteps.push({
      id: `u${i}`,
      op: "union",
      inputs: [`u${i - 1}`, `u${i - 1}`, "b"],
      mode: "all",
    });
  }
  const deepUnionView = buildAndRender({
    id: "deep_union_view",
    title: "深层合并渲染",
    steps: unionDagSteps,
  });
  expect(deepUnionView.html.length).toBeLessThan(40_000);
  expect(deepUnionView.paragraphs).toBeLessThan(120);
  expect(deepUnionView.text).toContain("过长而未展开的计算");
  expect(deepUnionView.text).toContain("高职级人数。");
  expect(deepUnionView.text).toContain("低职级人数。");

  // 9. Direct-aggregate elided UNION still renders distinct HTML when an underlying aggregate changes.
  const directElidedUnion = (secondMeasure: Record<string, unknown>) => {
    const steps: object[] = [
      scan,
      { id: "p6", op: "filter", from: "raw", where: "job_level = 'P6'" },
      { id: "p4", op: "filter", from: "raw", where: "job_level = 'P4'" },
      { ...byOrg, id: "a", from: "p6", measures: { n: { ...people, title: "高职级人数" } } },
      { ...byOrg, id: "b", from: "p4", measures: { n: secondMeasure } },
      { id: "u0", op: "union", inputs: ["a", "b"], mode: "all" },
    ];
    for (let i = 1; i <= 8; i++) {
      steps.push({
        id: `u${i}`,
        op: "union",
        inputs: [`u${i - 1}`, `u${i - 1}`, "b"],
        mode: "all",
      });
    }
    return buildAndRender({
      id: `direct_elided_${String(secondMeasure.op)}`,
      title: "直聚合折叠",
      steps,
    });
  };
  const elidedDistinct = directElidedUnion({ ...people, title: "低职级人数" });
  const elidedCount = directElidedUnion({ op: "count", title: "低职级人数" });
  expect(elidedDistinct.html).not.toBe(elidedCount.html);
  expect(elidedDistinct.text).toContain("按员工编号去重计数");
  expect(elidedCount.text).toContain("统计记录数");

  // 10. Re-aggregating (`SUM`) over an elided UNION resolves every figure label and distinguishes the last branch.
  const reAggElidedUnion = (lastBranch: "a" | "b") => {
    const steps: object[] = [
      scan,
      { id: "p6", op: "filter", from: "raw", where: "job_level = 'P6'" },
      { id: "p4", op: "filter", from: "raw", where: "job_level = 'P4'" },
      { ...byOrg, id: "a", from: "p6", measures: { n: { ...people, title: "高职级人数" } } },
      { ...byOrg, id: "b", from: "p4", measures: { n: { ...people, title: "低职级人数" } } },
      { id: "u0", op: "union", inputs: ["a", "b"], mode: "all" },
    ];
    for (let i = 1; i <= 7; i++) {
      steps.push({
        id: `u${i}`,
        op: "union",
        inputs: [`u${i - 1}`, `u${i - 1}`, i === 7 ? lastBranch : "b"],
        mode: "all",
      });
    }
    steps.push({
      id: "sum",
      op: "aggregate",
      from: "u7",
      by: [],
      measures: { total: { op: "sum", column: "n", title: "总人数" } },
    });
    return buildAndRender({ id: `reagg_elided_${lastBranch}`, title: "折叠再汇总", steps });
  };
  const reElidedB = reAggElidedUnion("b");
  const reElidedA = reAggElidedUnion("a");
  expect(reElidedA.html).not.toBe(reElidedB.html);
  expect(reElidedA.text).not.toContain("统计方式：按员工编号去重计数");
  expect(reElidedA.text).toContain("高职级人数：按员工编号去重计数");
  expect(reElidedA.text).toContain("低职级人数：按员工编号去重计数");
});

test("引用多度量指标的次要度量（含指标标题子串）时收起态标明度量名与统计方式", () => {
  const secFigs = {
    avg_lvl: figure("离职人数", headcount.rows.staff!, {
      fn: "avg",
      of: column("汇报层级", "lvl"),
    }),
  };
  const secondaryReading = define(
    [{ key: "avg_lvl", title: "离职人数", formula: leaf({ figures: secFigs }, "avg_lvl") }],
    { figures: secFigs, rows: [headcount.rows.staff!] },
  );
  const uses = usesOf(
    use("m", "voluntary_leavers", secondaryReading, {
      key: "m.avg_lvl",
      title: "主动离职人数",
      measure_key: "avg_lvl",
      measure_title: "离职人数",
    }),
  );
  const def = define([{ title: "离职人数", formula: leaf({ uses }, "m.avg_lvl") }], { uses });
  const { container } = render(<ReadingView reading={def} />);
  const call = container.querySelector(".group\\/call")!;
  expect(call.textContent).toContain("主动离职人数");
  expect(call.textContent).toContain("取「离职人数」");
  expect(call.textContent).toContain("汇报层级取平均");
});
