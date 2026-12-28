import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { buildDefinition } from "../src/engine/definition.ts";
import { censorScopes, projectRunFacts } from "../src/engine/run_facts.ts";
import { composeView } from "../src/engine/view.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import type { AnalysisViewer } from "../src/engine/types.ts";
import {
  aggregateText,
  DefinitionSchema,
  formatGovernanceGate,
  formatRowStep,
  resolveLeafLabels,
  RunFactsSchema,
  termText,
  type Definition,
  type GovernanceGate,
} from "../src/protocol/reading.ts";
import { buildFixture, orgHealthUnit, unit, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());
const context = {
  catalog: fx.catalog,
  registry: new UnitRegistry(),
  viewer: VIEWERS.all,
  manifest: fx.manifest,
  clock: { kind: "point", at: "2026-11" } as const,
};

function read(steps: object[], extra: object = {}) {
  const checked = typeCheck({
    ...context,
    unit: compileHybridUnit({ id: "probe", title: "口径", steps, ...extra }),
  });
  if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
  return DefinitionSchema.parse(buildDefinition(checked.checked));
}
const labelled = (d: Definition) => ({ labels: resolveLeafLabels(undefined, d) });
const stepsOf = (d: Definition, id: string) =>
  d.rows[id]!.steps.map((step) => formatRowStep(step, labelled(d)));

const YTD = "during(start_of_year(clock), clock)";
const people = { op: "count_distinct", column: "employee_id" };
const staff = { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" };
const by_org = { op: "aggregate", by: ["org_name"] };
const sums = {
  ...by_org,
  id: "agg",
  from: "raw",
  measures: { staff: people, fte: { op: "sum", column: "fte" } },
};

/** Formulas in words, with each figure by the key of its measure. */
function formulas(steps: object[]) {
  const { measures, figures } = read(steps);
  const labels = Object.fromEntries(
    Object.keys(figures).map((key) => [key, key.slice(key.lastIndexOf(".") + 1)]),
  );
  return Object.fromEntries(measures.map((m) => [m.key, termText(m.formula, { labels })]));
}

describe("formulas", () => {
  test("a sum inside a product or quotient keeps its own brackets", () => {
    const cols = { rate: "net / staff", rest: "staff - net", scaled: "fte * 100 / staff" };
    assert.deepEqual(
      formulas([
        staff,
        sums,
        { id: "gap", op: "derive", from: "agg", cols: { net: "staff - fte" } },
        { id: "calc", op: "derive", from: "gap", cols },
        { id: "out", op: "select", from: "calc", cols: ["org_name", ...Object.keys(cols)] },
      ]),
      {
        rate: "（staff − fte） ÷ staff",
        rest: "staff − （staff − fte）",
        scaled: "fte × 100 ÷ staff",
      },
    );
  });

  test("windows and branches over aggregated rows are part of the formula", () => {
    assert.deepEqual(
      formulas([
        staff,
        sums,
        {
          id: "ranked",
          op: "window",
          from: "agg",
          by: [],
          order: ["staff desc"],
          functions: { running: { fn: "sum", column: "fte" } },
        },
        {
          id: "sized",
          op: "derive",
          from: "ranked",
          cols: { size: "CASE WHEN staff > 50 THEN fte ELSE 0 END" },
        },
        { id: "out", op: "select", from: "sized", cols: ["org_name", "running", "size"] },
      ]),
      {
        running: "在全部记录内、按staff降序排列的fte的累计合计",
        size: "［staff > 50 时取 fte；否则取 0］",
      },
    );
  });

  test("columns that build on each other cannot blow a formula up", () => {
    const doubling = Array.from({ length: 60 }, (_, i) => ({
      id: `d${i + 1}`,
      op: "derive",
      from: i ? `d${i}` : "agg",
      cols: { [`x${i + 1}`]: i ? `x${i} + x${i}` : "staff + staff" },
    }));
    const reading = read([
      staff,
      sums,
      ...doubling,
      { id: "out", op: "select", from: "d60", cols: ["org_name", "x60"] },
    ]);
    assert.ok(JSON.stringify(reading).length < 100_000);
    assert.match(JSON.stringify(reading), /"t":"elided"/);
  });
});

describe("rows", () => {
  test("survival lookups and windows are steps, with the columns they add as fields", () => {
    const definition = read([
      { id: "promo", op: "scan", source: "promotions", time: YTD },
      {
        id: "ranked",
        op: "window",
        from: "promo",
        by: ["employee_id"],
        order: ["promotion_date desc"],
        functions: { nth: { fn: "row_number", title: "晋升序号" } },
      },
      {
        id: "seen",
        op: "attach_survival",
        from: "ranked",
        source: "employment_survival",
        time: "at(clock)",
        entity_col: "employee_id",
        right_prefix: "now_",
      },
      {
        ...by_org,
        id: "agg",
        from: "seen",
        measures: {
          staying: { ...people, where: "now_employment_status = 'active'" },
          latest: { op: "count", where: "nth = 1" },
        },
      },
    ]);
    const { figures, rows } = definition;
    const words = labelled(definition);
    assert.deepEqual(
      Object.values(figures).map((f) => [f.site.title, f.rows, termText(f.where!, words)]),
      [
        [undefined, "seen", "在职状态 = active"],
        [undefined, "seen", "晋升序号 = 1"],
      ],
    );
    assert.deepEqual(Object.keys(rows), ["seen"]);
    assert.deepEqual(stepsOf(definition, "seen"), [
      "读取「晋升记录」年初至今",
      "逐行计算「晋升序号」",
      "对照「全局在职存续」核对是否仍在职（按员工匹配）",
    ]);
    const [nth] = Object.values(rows.seen!.fields!);
    assert.equal(termText(nth!.term, words), "按员工分组、按晋升日期降序排列的序号");
  });

  test("a condition belongs to the rows it narrows, before or after they are summed up", () => {
    const planned = { op: "sum", column: "planned_headcount", title: "计划编制" };
    const params = [{ name: "org", type: "string", title: "组织", default: "Org A" }];
    const plan = [
      { id: "plan", op: "scan", source: "headcount_plan", time: "at(clock)" },
      { id: "scoped", op: "filter", from: "plan", label: "本组织", where: "org_name = param(org)" },
    ];
    const summed = read(
      [
        ...plan,
        { ...by_org, id: "agg", from: "scoped", measures: { planned } },
        { id: "large", op: "filter", from: "agg", where: "planned > 10" },
      ],
      { params },
    );
    const [, scoped] = summed.rows.scoped!.steps;
    assert.deepEqual(scoped!.site, { step: "scoped", title: "本组织" });
    const { labels } = labelled(summed);
    assert.equal(formatRowStep(scoped!, { labels }), "仅保留 组织 = 〈组织〉");
    assert.equal(
      formatRowStep(scoped!, { labels, params: { org: "Org A" } }),
      "仅保留 组织 = Org A",
    );
    assert.deepEqual(
      summed.result.map((step) => formatRowStep(step, { labels })),
      ["仅保留 计划编制 > 10"],
    );
    // Facts a source already holds per organization are its rows, not a result of the recipe.
    const direct = read(plan, { params });
    assert.equal(direct.rows.scoped!.fp, summed.rows.scoped!.fp);
    assert.equal(direct.org_context, "编制组织");
    assert.deepEqual(direct.result, []);
  });

  test("facts set beside a figure without being summed up still name their source", () => {
    const { measures, rows, result } = read([
      staff,
      { ...by_org, id: "agg", from: "raw", measures: { staff: people } },
      { id: "plan", op: "scan", source: "headcount_plan", time: "at(clock)" },
      {
        id: "both",
        op: "left_join",
        left: "agg",
        right: "plan",
        on: ["org_name"],
        org_attribution: "left",
      },
    ]);
    assert.deepEqual(
      measures.map((m) => m.formula.t),
      ["figure"],
    );
    assert.partialDeepStrictEqual(result, [{ r: "match", with: "plan", target_title: "编制计划" }]);
    assert.deepEqual(
      Object.values(rows).map((r) => [r.id, r.org_context]),
      [
        ["raw", undefined],
        ["plan", "编制组织"],
      ],
    );
  });

  test("conditions are put in words by the titles of their columns", () => {
    const filtered = (where: string) => {
      const definition = read([
        staff,
        { id: "kept", op: "filter", from: "raw", where },
        { ...sums, from: "kept" },
      ]);
      return stepsOf(definition, "kept")[1]!.replace("仅保留 ", "");
    };
    for (const [where, text] of [
      ["3 <= management_level AND job_level IN ('P5', 'P6')", "汇报层级 ≥ 3，且 职级 ∈ P5、P6"],
      ["NOT job_level IN ('P5')", "职级 ∉ P5"],
      ["manager_id IS NULL", "直属上级 为空"],
      ["job_level = 'P5' OR fte > 1", "职级 = P5 或 FTE > 1"],
      [
        "(job_level = 'P5' OR fte > 1) AND fte > management_level",
        "（职级 = P5 或 FTE > 1），且 FTE > 汇报层级",
      ],
    ] as const)
      assert.equal(filtered(where), text);
  });

  test("a renamed column is not the column it takes its name from", () => {
    const definition = read([
      staff,
      { id: "a", op: "select", from: "raw", cols: ["org_name", "fte as load"] },
      { id: "b", op: "select", from: "raw", cols: ["org_name", "management_level as load"] },
      { ...by_org, id: "x", from: "a", measures: { x: { op: "max", column: "load" } } },
      { ...by_org, id: "y", from: "b", measures: { y: { op: "max", column: "load" } } },
      { id: "both", op: "left_join", left: "x", right: "y", on: ["org_name"] },
      { id: "calc", op: "derive", from: "both", cols: { gap: "x - y" } },
      { id: "out", op: "select", from: "calc", cols: ["org_name", "gap"] },
    ]);
    const { labels } = labelled(definition);
    assert.equal(
      termText(definition.measures[0]!.formula, { labels }),
      "FTE取最大值 − 汇报层级取最大值",
    );
  });

  test("a column brought by a join is told apart from the row's own", () => {
    const definition = read([
      staff,
      {
        id: "then",
        op: "scan",
        source: "staff_snapshot",
        time: "at(end_of_month(clock - 1 month))",
      },
      {
        id: "both",
        op: "left_join",
        left: "raw",
        right: "then",
        on: ["employee_id"],
        right_prefix: "then_",
        org_attribution: "left",
      },
      { id: "moved", op: "filter", from: "both", where: "then_job_level != job_level" },
      { ...by_org, id: "agg", from: "moved", measures: { moved: people } },
    ]);
    assert.equal(stepsOf(definition, "moved").at(-1), "仅保留 对应记录的职级 ≠ 职级");
  });

  test("an aggregate over aggregated rows keeps both levels", () => {
    const definition = read([
      { id: "events", op: "scan", source: "promotions", time: YTD },
      {
        id: "months",
        op: "derive",
        from: "events",
        cols: { month: { expr: "date_trunc('month', promotion_date)", title: "晋升月份" } },
      },
      {
        id: "monthly",
        op: "aggregate",
        from: "months",
        by: ["month"],
        measures: { n: { ...people, title: "当月晋升人数" } },
      },
      {
        id: "agg",
        op: "aggregate",
        from: "monthly",
        by: [],
        measures: { busy: { op: "count", where: "n > 5" } },
      },
    ]);
    const words = labelled(definition);
    const busy = definition.figures["agg.busy"]!;
    assert.equal(aggregateText(busy, words), "统计记录数");
    assert.equal(termText(busy.where!, words), "当月晋升人数 > 5");
    assert.deepEqual(stepsOf(definition, busy.rows), ["按晋升月份汇总，每组一行"]);
    assert.deepEqual(Object.keys(definition.figures).toSorted(), ["agg.busy", "monthly.n"]);
  });

  test("org attribution is named once where all share it, and per part where they differ", () => {
    const shared = read([staff, sums]);
    assert.equal(shared.org_context, "月末快照组织");
    assert.ok(Object.values(shared.rows).every((r) => r.org_context === undefined));
    const checked = typeCheck({ ...context, unit: orgHealthUnit() });
    assert.ok(checked.ok);
    const mixed = buildDefinition(checked.checked);
    const named = new Set(Object.values(mixed.rows).flatMap((r) => r.org_context ?? []));
    assert.deepEqual([...named, mixed.org_context].filter(Boolean).toSorted(), [
      "月末快照组织",
      "问卷组织",
    ]);
  });
});

describe("run facts", () => {
  const run = async (viewer: AnalysisViewer) => {
    const nodes = compileHybridUnit({ steps: [staff, sums] }).nodes;
    const result = await executeUnit({
      ...context,
      viewer,
      unit: unit("probe", nodes, "agg"),
      instance: fx.instance,
    });
    if (!result.ok) assert.fail(JSON.stringify(result.diagnostics));
    return result.result;
  };

  test("a viewer who may read everything meets no gate, and any other the scope they have", async () => {
    const everyone = await run(VIEWERS.all);
    assert.deepEqual(everyone.run_facts, {
      bound_params: {},
      clock_points: ["2026-11"],
      watermarks: [
        { source_id: "staff_snapshot", source_title: "员工月末快照", through: "2026-12" },
      ],
      view_filters: [],
      gates: [],
    });
    const scoped = await run(VIEWERS.deptA);
    assert.deepEqual(
      projectRunFacts(scoped, censorScopes(scoped.checked)).run_facts.gates.map(
        formatGovernanceGate,
      ),
      ["按你的数据权限，只统计部门 10 及其下级"],
    );
    assert.deepEqual(
      scoped.reading,
      everyone.reading,
      "a definition does not depend on its reader",
    );
  });

  test("一个筛选条件在多个来源或指标间使用同一基本单位，运行事实保留实际字段", async () => {
    const catalog = structuredClone(fx.catalog);
    const value_unit = { symbol: "人月" };
    const source = catalog.sources.staff_snapshot!;
    source.columns.fte!.value_unit = value_unit;
    const other = { ...structuredClone(source), id: "other" };
    catalog.sources.other = other;
    const registry = new UnitRegistry();
    const metric = (id: string, steps: object[]) =>
      registry.register(
        compileHybridUnit({
          id,
          title: id,
          space: "certified",
          status: "certified",
          steps,
        }),
      );
    const counted = (from: string, id: string) => ({
      ...by_org,
      from,
      id,
      measures: { [id]: { op: "count", title: id } },
    });
    const first = [staff, counted("raw", "a")];
    const second = [{ ...staff, id: "alt", source: "other" }, counted("alt", "b")];
    metric("first", first);
    metric("second", second);
    metric("both", [
      ...first,
      ...second,
      { id: "joined", op: "full_join", left: "a", right: "b", on: ["org_name"] },
    ]);
    const filter = { column: "fte", op: "gte", value: 0.5 } as const;
    const compose = (...ids: string[]) =>
      composeView({
        catalog,
        registry,
        view: {
          id: "trial",
          title: "试算",
          space: "personal",
          metrics: ids.map((unit_id) => ({ unit_id })),
          filters: [filter],
        },
      });
    const composed = compose("first");
    const result = await executeUnit({
      ...context,
      catalog,
      registry,
      instance: fx.instance,
      unit: composed.unit,
      view_filters: composed.view_filters,
    });
    if (!result.ok) assert.fail(JSON.stringify(result.diagnostics));
    assert.deepEqual(RunFactsSchema.parse(result.result.run_facts).view_filters, [
      { title: "FTE", filter, value_unit },
    ]);
    for (const ids of [["both"], ["first", "second"]]) {
      other.columns.fte!.value_unit = { ...value_unit, scale: "万" };
      assert.deepEqual(compose(...ids).view_filters, composed.view_filters);
      other.columns.fte!.value_unit = { symbol: "小时" };
      assert.throws(() => compose(...ids), /基本单位不一致/);
      delete other.columns.fte!.value_unit;
      assert.throws(() => compose(...ids), /基本单位不一致/);
    }
  });

  test("every protection is worded plainly", () => {
    const cases: [GovernanceGate, string][] = [
      [
        {
          kind: "viewer_scope",
          clauses: [
            { orgs: ["甲部"], dept_ids: ["10"] },
            { orgs: ["乙部"], dept_ids: [] },
          ],
        },
        "按你的数据权限，只统计组织「甲部」、部门 10 及其下级，且属于组织「乙部」",
      ],
      [
        { kind: "viewer_scope", clauses: [{ orgs: [], dept_ids: [] }] },
        "你的账号没有可查看的组织范围，结果为空",
      ],
      [{ kind: "anonymous", k: 5 }, "匿名问卷只按安全维度汇总，不足 5 份答卷的结果已隐藏"],
      [{ kind: "min_support", thresholds: [3, 5] }, "人数不足 3、5 人的分组已隐藏"],
      [{ kind: "suppressed", thresholds: [5], cells: 2 }, "人数不足 5 人的单元格已隐藏，共 2 处"],
      [
        {
          kind: "censored",
          columns: ["rate"],
          amount: 90,
          unit: "day",
          k: 5,
          excluded: [{ clock_label: "2026-11", count: null }],
        },
        "未满 90 天观察期的样本已自动排除（排除数量受保护）",
      ],
    ];
    for (const [gate, words] of cases) assert.equal(formatGovernanceGate(gate), words);
  });
});
