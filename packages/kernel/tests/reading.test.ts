import assert from "node:assert/strict";
import { afterAll, describe, test } from "bun:test";
import { buildDefinition } from "../src/engine/definition.ts";
import { diffDefinitions } from "../src/engine/diff.ts";
import { censorScopes, projectRunFacts } from "../src/engine/run_facts.ts";
import { composeView } from "../src/engine/view.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { checkDefinition, typeCheck } from "../src/engine/type_checker.ts";
import type { AnalysisViewer } from "../src/engine/types.ts";
import {
  aggregateText,
  DefinitionSchema,
  degenerateTerms,
  directReadOf,
  formatGovernanceGate,
  formatRowStep,
  identityOf,
  resolveLeafLabels,
  RunFactsSchema,
  termText,
  type Definition,
  type GovernanceGate,
} from "../src/protocol/reading.ts";
import { buildFixture, orgHealthUnit, unit, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());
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

  test("called descriptions, left-hand group titles, and union/matched wording stay concise", () => {
    const registry = new UnitRegistry();
    const baseMetric = compileHybridUnit({
      id: "base_people",
      title: "在职基数",
      description: "观察月末在职的正式员工人数。",
      space: "certified",
      status: "certified",
      steps: [
        staff,
        { id: "a", op: "select", from: "raw", cols: ["org_name", "employee_id"] },
        { id: "b", op: "select", from: "raw", cols: ["org_name", "employee_id"] },
        { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
        { ...by_org, id: "agg", from: "u", measures: { base_n: { ...people, title: "在职基数" } } },
      ],
    });
    const numMetric = compileHybridUnit({
      id: "promo_people",
      title: "晋升人数",
      description: "年内获得晋升的正式员工人数。",
      space: "certified",
      status: "certified",
      steps: [
        { id: "base", op: "call", unit_id: "base_people", version: "1" },
        { id: "ev", op: "scan", source: "promotions", time: YTD },
        {
          ...by_org,
          id: "ev_agg",
          from: "ev",
          measures: { raw_n: { ...people, title: "晋升原始人数" } },
        },
        {
          id: "aligned",
          op: "left_join",
          left: "base",
          right: "ev_agg",
          on: ["org_name"],
          org_attribution: "left",
        },
        { id: "res", op: "derive", from: "aligned", cols: { promo_n: "coalesce(raw_n, 0)" } },
        { id: "out", op: "select", from: "res", cols: ["org_name", "promo_n"] },
      ],
    });
    registry.register(baseMetric);
    registry.register(numMetric);
    const rate = compileHybridUnit({
      id: "promo_rate",
      title: "晋升率",
      steps: [
        { id: "base", op: "call", unit_id: "base_people", version: "1" },
        { id: "num", op: "call", unit_id: "promo_people", version: "1" },
        { id: "aligned", op: "left_join", left: "base", right: "num", on: ["org_name"] },
        { id: "res", op: "derive", from: "aligned", cols: { rate: "safe_div(promo_n, base_n)" } },
        { id: "out", op: "select", from: "res", cols: ["org_name", "rate"] },
      ],
    });
    const checked = typeCheck({ ...context, registry, unit: rate });
    if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
    const def = DefinitionSchema.parse(buildDefinition(checked.checked));
    const ctx = labelled(def);
    assert.equal(def.uses["base.base_n"]!.description, "观察月末在职的正式员工人数。");
    assert.equal(def.uses["num.promo_n"]!.description, "年内获得晋升的正式员工人数。");
    assert.deepEqual(def.measures[0]!.plain_uses, ["num.promo_n"]);
    assert.equal(
      termText(def.measures[0]!.formula, {
        ...ctx,
        plainUses: new Set(def.measures[0]!.plain_uses),
      }),
      "晋升人数 ÷ 在职基数",
    );
    assert.deepEqual(
      def.result.map((s) => formatRowStep(s, ctx, "分组")),
      ["仅保留「在职基数」中的分组（按组织匹配）"],
    );
    const numReading = def.uses["num.promo_n"]!.reading;
    assert.deepEqual(
      numReading.result.map((s) => formatRowStep(s, labelled(numReading), "分组")),
      ["仅保留「在职基数」中的分组（按组织匹配）"],
    );
    const baseReading = def.uses["base.base_n"]!.reading;
    const baseFig = baseReading.figures["agg.base_n"]!;
    assert.equal(aggregateText(baseFig, labelled(baseReading)), "按员工去重计数");
  });

  test("called and expanded joins preserve identical formula fingerprints, degeneracy, and diffs", () => {
    const registry = new UnitRegistry();
    const hc = compileHybridUnit({
      id: "hc_by_org",
      title: "在职人数",
      space: "certified",
      status: "certified",
      steps: [
        staff,
        { ...by_org, id: "agg", from: "raw", measures: { n: { ...people, title: "人数" } } },
      ],
    });
    const hcZero = compileHybridUnit({
      id: "hc_zero",
      title: "含零在职人数",
      space: "certified",
      status: "certified",
      steps: [
        staff,
        { ...by_org, id: "agg", from: "raw", measures: { n: { ...people, title: "人数" } } },
        { id: "d", op: "derive", from: "agg", cols: { inc_n: "coalesce(n, 0)" } },
        { id: "out", op: "select", from: "d", cols: ["org_name", "inc_n"] },
      ],
    });
    const topOrg = compileHybridUnit({
      id: "top_org_hc",
      title: "榜首组织人数",
      space: "certified",
      status: "certified",
      steps: [
        staff,
        { ...by_org, id: "agg", from: "raw", measures: { n: { ...people, title: "人数" } } },
        { id: "top1", op: "sort_limit", from: "agg", order: ["n desc"], limit: 1 },
      ],
    });
    registry.register(hc);
    registry.register(hcZero);
    registry.register(topOrg);

    const checkOf = (u: ReturnType<typeof compileHybridUnit>) => {
      const checked = typeCheck({ ...context, registry, unit: u });
      if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
      return checked.checked;
    };

    // 1. Calling the same whole metric twice vs expanding it yields identical formula fp & degeneracy.
    const calledSame = buildDefinition(
      checkOf(
        compileHybridUnit({
          id: "same_called",
          title: "同类比",
          steps: [
            { id: "a", op: "call", unit_id: "hc_by_org", version: "1" },
            { id: "b", op: "call", unit_id: "hc_by_org", version: "1" },
            {
              id: "j",
              op: "left_join",
              left: "a",
              right: "b",
              on: ["org_name"],
              right_prefix: "r_",
            },
            { id: "d", op: "derive", from: "j", cols: { ratio: "r_n / n" } },
            { id: "out", op: "select", from: "d", cols: ["org_name", "ratio"] },
          ],
        }),
      ),
    );
    const expandedSame = read([
      staff,
      { ...by_org, id: "a", from: "raw", measures: { n: { ...people, title: "人数" } } },
      { ...by_org, id: "b", from: "raw", measures: { n: { ...people, title: "人数" } } },
      { id: "j", op: "left_join", left: "a", right: "b", on: ["org_name"], right_prefix: "r_" },
      { id: "d", op: "derive", from: "j", cols: { ratio: "r_n / n" } },
      { id: "out", op: "select", from: "d", cols: ["org_name", "ratio"] },
    ]);
    assert.equal(calledSame.measures[0]!.formula.fp, expandedSame.measures[0]!.formula.fp);
    assert.equal(degenerateTerms(calledSame.measures[0]!.formula).length, 1);
    assert.equal(degenerateTerms(expandedSame.measures[0]!.formula).length, 1);

    // 2. Left `coalesce(n, 0)` vs right `top1(n)` must not collapse `coalesce(r_n, 0) / inc_n` into `inc_n / inc_n`.
    const partialUnit = compileHybridUnit({
      id: "partial_ratio",
      title: "局部占比",
      steps: [
        { id: "l", op: "call", unit_id: "hc_zero", version: "1" },
        { id: "r", op: "call", unit_id: "top_org_hc", version: "1" },
        { id: "j", op: "left_join", left: "l", right: "r", on: ["org_name"] },
        { id: "d", op: "derive", from: "j", cols: { ratio: "coalesce(n, 0) / inc_n" } },
        { id: "out", op: "select", from: "d", cols: ["org_name", "ratio"] },
      ],
    });
    const selfUnit = compileHybridUnit({
      id: "self_ratio",
      title: "自比",
      steps: [
        { id: "l", op: "call", unit_id: "hc_zero", version: "1" },
        { id: "r", op: "call", unit_id: "top_org_hc", version: "1" },
        { id: "j", op: "left_join", left: "l", right: "r", on: ["org_name"] },
        { id: "d", op: "derive", from: "j", cols: { ratio: "inc_n / inc_n" } },
        { id: "out", op: "select", from: "d", cols: ["org_name", "ratio"] },
      ],
    });
    const partial = buildDefinition(checkOf(partialUnit));
    const selfRatio = buildDefinition(checkOf(selfUnit));
    assert.notEqual(partial.measures[0]!.formula.fp, selfRatio.measures[0]!.formula.fp);
    assert.deepEqual(degenerateTerms(partial.measures[0]!.formula), []);
    assert.equal(degenerateTerms(selfRatio.measures[0]!.formula).length, 1);
    const partialDef = checkDefinition({ ...context, registry, unit: partialUnit });
    const selfDef = checkDefinition({ ...context, registry, unit: selfUnit });
    assert.ok(partialDef.ok && selfDef.ok);
    const diff = diffDefinitions(partialDef.checked, selfDef.checked, registry);
    assert.equal(diff.equivalence, "calculation");
    assert.ok(diff.changes.some((c) => c.part === "formula"));
  });

  test("restricted right-hand joins keep matched semantics and secondary measures omit metric description", () => {
    // Restricted right-hand aggregate (limit 1) joined with full aggregate must not collapse to `人数 ÷ 人数`.
    const restricted = read([
      staff,
      { ...by_org, id: "agg", from: "raw", measures: { n: { ...people, title: "人数" } } },
      { id: "top1", op: "sort_limit", from: "agg", order: ["n desc"], limit: 1 },
      {
        id: "j",
        op: "left_join",
        left: "agg",
        right: "top1",
        on: ["org_name"],
        right_prefix: "r_",
      },
      { id: "calc", op: "derive", from: "j", cols: { share: "r_n / n" } },
      { id: "out", op: "select", from: "calc", cols: ["org_name", "share"] },
    ]);
    assert.equal(
      termText(restricted.measures[0]!.formula, labelled(restricted)),
      "对应记录的人数 ÷ 人数",
    );

    // Multi-measure metric: primary measure keeps unit description, secondary measure omits it.
    const registry = new UnitRegistry();
    registry.register(
      compileHybridUnit({
        id: "staff_multi",
        title: "在职人数",
        description: "统计当前月员工人数。",
        primary_measure: "hc",
        space: "certified",
        status: "certified",
        steps: [
          staff,
          {
            ...by_org,
            id: "agg",
            from: "raw",
            measures: {
              hc: { ...people, title: "在职人数" },
              avg_lvl: { op: "avg", column: "management_level", title: "平均汇报层级" },
            },
          },
        ],
      }),
    );
    const caller = compileHybridUnit({
      id: "use_multi",
      title: "多度量引用",
      steps: [
        { id: "c", op: "call", unit_id: "staff_multi", version: "1" },
        { id: "d", op: "derive", from: "c", cols: { score: "hc + avg_lvl" } },
        { id: "out", op: "select", from: "d", cols: ["org_name", "score"] },
      ],
    });
    const checked = typeCheck({ ...context, registry, unit: caller });
    if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
    const def = DefinitionSchema.parse(buildDefinition(checked.checked));
    assert.equal(def.uses["c.hc"]!.description, "统计当前月员工人数。");
    assert.equal(def.uses["c.avg_lvl"]!.description, undefined);
    assert.equal(def.uses["c.avg_lvl"]!.measure_title, "平均汇报层级");
  });

  test("deep chained full joins memoize branch titles in linear time without duplicates", () => {
    const steps: object[] = [
      staff,
      { ...by_org, id: "a0", from: "raw", measures: { n: { ...people, title: "人数" } } },
      { id: "ev", op: "scan", source: "promotions", time: YTD },
      { ...by_org, id: "b0", from: "ev", measures: { m: { ...people, title: "晋升" } } },
      {
        id: "j0",
        op: "full_join",
        left: "a0",
        right: "b0",
        on: ["org_name"],
        org_attribution: "left",
      },
      { id: "p0", op: "select", from: "j0", cols: ["org_name", "n"] },
    ];
    for (let i = 1; i <= 16; i++) {
      steps.push(
        {
          id: `j${i}`,
          op: "full_join",
          left: `p${i - 1}`,
          right: `p${i - 1}`,
          on: ["org_name"],
          right_prefix: `r${i}_`,
        },
        { id: `p${i}`, op: "select", from: `j${i}`, cols: ["org_name", "n"] },
      );
    }
    const checked = typeCheck({
      ...context,
      unit: compileHybridUnit({ id: "probe", title: "口径", steps }),
    });
    if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
    const start = performance.now();
    const def = DefinitionSchema.parse(buildDefinition(checked.checked));
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 100, `expected linear titleOf, took ${elapsed.toFixed(1)}ms`);
    const last = def.result.at(-1);
    assert.ok(last?.r === "match");
    assert.equal(last.left_title, "员工月末快照、晋升记录");
    assert.equal(last.target_title, "员工月末快照、晋升记录");
  });

  test("plain_uses, union order/call-stub retention, same-named join disambiguation, and directReadOf", () => {
    const registry = new UnitRegistry();
    const register = (u: ReturnType<typeof compileHybridUnit>) => {
      registry.register(u);
      return u;
    };
    const hcAll = register(
      compileHybridUnit({
        id: "hc_all",
        title: "在职人数",
        space: "certified",
        status: "certified",
        steps: [
          staff,
          { ...by_org, id: "agg", from: "raw", measures: { n: { ...people, title: "人数" } } },
        ],
      }),
    );
    const hcTop1 = register(
      compileHybridUnit({
        id: "hc_top1",
        title: "在职人数",
        space: "certified",
        status: "certified",
        steps: [
          staff,
          { ...by_org, id: "agg", from: "raw", measures: { n: { ...people, title: "人数" } } },
          { id: "top1", op: "sort_limit", from: "agg", order: ["n desc"], limit: 1 },
        ],
      }),
    );
    const hcZero = register(
      compileHybridUnit({
        id: "hc_zero_plain",
        title: "全员人数",
        space: "certified",
        status: "certified",
        steps: [
          staff,
          { ...by_org, id: "agg", from: "raw", measures: { n: { ...people, title: "全员人数" } } },
          { id: "d", op: "derive", from: "agg", cols: { z: "coalesce(n, 0)" } },
          { id: "out", op: "select", from: "d", cols: ["org_name", "z"] },
        ],
      }),
    );
    const tierHigh = register(
      compileHybridUnit({
        id: "tier_high",
        title: "分层人数",
        space: "certified",
        status: "certified",
        steps: [
          staff,
          { id: "f", op: "filter", from: "raw", where: "job_level = 'P6'" },
          { ...by_org, id: "agg", from: "f", measures: { n: { ...people, title: "分层人数" } } },
        ],
      }),
    );
    const tierLow = register(
      compileHybridUnit({
        id: "tier_low",
        title: "分层人数",
        space: "certified",
        status: "certified",
        steps: [
          staff,
          { id: "f", op: "filter", from: "raw", where: "job_level = 'P4'" },
          { ...by_org, id: "agg", from: "f", measures: { n: { ...people, title: "分层人数" } } },
        ],
      }),
    );
    const build = (u: ReturnType<typeof compileHybridUnit>) => {
      const checked = typeCheck({ ...context, registry, unit: u });
      if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
      return DefinitionSchema.parse(buildDefinition(checked.checked));
    };
    const renderFormula = (d: Definition) => {
      const m = d.measures[0]!;
      return termText(m.formula, {
        ...labelled(d),
        plainUses: m.plain_uses ? new Set(m.plain_uses) : undefined,
      });
    };

    // 1. `(high LEFT JOIN all) FULL JOIN low` keeps `对应记录的` whether `all` is whole or coalesced.
    for (const [midId, midCol] of [
      [hcAll.id, "n"],
      [hcZero.id, "z"],
    ] as const) {
      const chained = build(
        compileHybridUnit({
          id: `chained_${midId}`,
          title: "级联比",
          steps: [
            { id: "hi", op: "call", unit_id: tierHigh.id, version: "1" },
            { id: "mid", op: "call", unit_id: midId, version: "1" },
            { id: "lo", op: "call", unit_id: tierLow.id, version: "1" },
            {
              id: "lj",
              op: "left_join",
              left: "hi",
              right: "mid",
              on: ["org_name"],
              right_prefix: "m_",
            },
            {
              id: "fj",
              op: "full_join",
              left: "lj",
              right: "lo",
              on: ["org_name"],
              right_prefix: "l_",
            },
            { id: "d", op: "derive", from: "fj", cols: { r: `safe_div(m_${midCol}, l_n)` } },
            { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
          ],
        }),
      );
      assert.match(renderFormula(chained), /^对应记录的/);
    }

    // 2. Self-join on coalesced metric keeps `对应记录的` because bare and matched share identity with different fps.
    const selfJoin = build(
      compileHybridUnit({
        id: "self_zero",
        title: "自关联",
        steps: [
          { id: "a", op: "call", unit_id: hcZero.id, version: "1" },
          { id: "b", op: "call", unit_id: hcZero.id, version: "1" },
          { id: "j", op: "left_join", left: "a", right: "b", on: ["org_name"], right_prefix: "r_" },
          { id: "d", op: "derive", from: "j", cols: { r: "safe_div(r_z, z)" } },
          { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
        ],
      }),
    );
    assert.equal(selfJoin.measures[0]!.plain_uses, undefined);
    assert.equal(renderFormula(selfJoin), "对应记录的全员人数 ÷ 全员人数");

    // 3. UNION ALL of same-fp calls (`hcAll` vs `hcTop1`) retains both uses and annotates stub group steps.
    const unionCalls = build(
      compileHybridUnit({
        id: "union_calls",
        title: "合并调用",
        steps: [
          { id: "a", op: "call", unit_id: hcAll.id, version: "1" },
          { id: "b", op: "call", unit_id: hcTop1.id, version: "1" },
          { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
        ],
      }),
    );
    assert.deepEqual(Object.keys(unionCalls.uses).toSorted(), ["a.n", "b.n"]);
    assert.equal(unionCalls.uses["b.n"]!.reading.result[0]?.r, "limit");
    assert.equal(
      unionCalls.rows.a!.steps[0]!.r === "group" && unionCalls.rows.a!.steps[0]!.use,
      "a.n",
    );
    assert.equal(
      unionCalls.rows.b!.steps[0]!.r === "group" && unionCalls.rows.b!.steps[0]!.use,
      "b.n",
    );

    // 4. `semi_join` against a called metric retains that call in `Definition.uses`.
    const semiCall = build(
      compileHybridUnit({
        id: "semi_call",
        title: "半关联调用",
        steps: [
          { id: "a", op: "call", unit_id: hcAll.id, version: "1" },
          { id: "b", op: "call", unit_id: hcTop1.id, version: "1" },
          { id: "s", op: "semi_join", left: "a", right: "b", on: ["org_name"] },
        ],
      }),
    );
    assert.deepEqual(Object.keys(semiCall.uses).toSorted(), ["a.n", "b.n"]);

    // 5. `opText("union")` preserves branch order and repetition count (`A、B、A` vs `A、B、B`).
    const aba = build(
      compileHybridUnit({
        id: "u_aba",
        title: "合并ABA",
        steps: [
          { id: "a", op: "call", unit_id: tierHigh.id, version: "1" },
          { id: "b", op: "call", unit_id: tierLow.id, version: "1" },
          { id: "u", op: "union", inputs: ["a", "b", "a"], mode: "all" },
        ],
      }),
    );
    const abb = build(
      compileHybridUnit({
        id: "u_abb",
        title: "合并ABB",
        steps: [
          { id: "a", op: "call", unit_id: tierHigh.id, version: "1" },
          { id: "b", op: "call", unit_id: tierLow.id, version: "1" },
          { id: "u", op: "union", inputs: ["a", "b", "b"], mode: "all" },
        ],
      }),
    );
    assert.notEqual(renderFormula(aba), renderFormula(abb));
    assert.equal(
      renderFormula(aba),
      "各分支的分层人数（tier_high）、分层人数（tier_low）、分层人数（tier_high）",
    );
    assert.equal(
      renderFormula(abb),
      "各分支的分层人数（tier_high）、分层人数（tier_low）、分层人数（tier_low）",
    );

    // 6. Swapping two same-named metrics in LEFT JOIN disambiguates `分组范围` via `left_ref`.
    const leftFirst = build(
      compileHybridUnit({
        id: "left_high",
        title: "高比低",
        steps: [
          { id: "hi", op: "call", unit_id: tierHigh.id, version: "1" },
          { id: "lo", op: "call", unit_id: tierLow.id, version: "1" },
          {
            id: "j",
            op: "left_join",
            left: "hi",
            right: "lo",
            on: ["org_name"],
            right_prefix: "r_",
          },
          { id: "d", op: "derive", from: "j", cols: { r: "safe_div(n, r_n)" } },
          { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
        ],
      }),
    );
    const rightFirst = build(
      compileHybridUnit({
        id: "left_low",
        title: "低比高",
        steps: [
          { id: "hi", op: "call", unit_id: tierHigh.id, version: "1" },
          { id: "lo", op: "call", unit_id: tierLow.id, version: "1" },
          {
            id: "j",
            op: "left_join",
            left: "lo",
            right: "hi",
            on: ["org_name"],
            right_prefix: "r_",
          },
          { id: "d", op: "derive", from: "j", cols: { r: "safe_div(r_n, n)" } },
          { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
        ],
      }),
    );
    assert.equal(
      formatRowStep(leftFirst.result[0]!, labelled(leftFirst), "分组"),
      "仅保留「分层人数（tier_high）」中的分组（按组织匹配）",
    );
    assert.equal(
      formatRowStep(rightFirst.result[0]!, labelled(rightFirst), "分组"),
      "仅保留「分层人数（tier_low）」中的分组（按组织匹配）",
    );

    // 7. `directReadOf` matches a lone top-level read and rejects unions or nested reads.
    const directDef = build(hcAll);
    assert.equal(directReadOf(directDef)?.source, "staff_snapshot");
    const unionRawDef = read([
      staff,
      { id: "p6", op: "filter", from: "raw", where: "job_level = 'P6'" },
      { id: "p4", op: "filter", from: "raw", where: "job_level = 'P4'" },
      { id: "s6", op: "select", from: "p6", cols: ["org_name", "employee_id"] },
      { id: "s4", op: "select", from: "p4", cols: ["org_name", "employee_id"] },
      { id: "u", op: "union", inputs: ["s6", "s4"], mode: "all" },
      { ...by_org, id: "agg", from: "u", measures: { n: people } },
    ]);
    assert.equal(directReadOf(unionRawDef), undefined);

    // 8. Nested call inside a semi-joined callee (`b` calls `basis` + `limit`) keeps `b.n`, not `b.basis.n`.
    const topFromBasis = (id: string, limit: number) =>
      register(
        compileHybridUnit({
          id,
          title: `前${limit}组织人数`,
          space: "certified",
          status: "certified",
          steps: [
            { id: "basis", op: "call", unit_id: hcAll.id, version: "1" },
            { id: "top", op: "sort_limit", from: "basis", order: ["n desc"], limit },
          ],
        }),
      );
    const b1 = topFromBasis("top_nested_1", 1);
    const b2 = topFromBasis("top_nested_2", 2);
    const semiNested1 = build(
      compileHybridUnit({
        id: "semi_nested_1",
        title: "嵌套半关联1",
        steps: [
          { id: "a", op: "call", unit_id: hcAll.id, version: "1" },
          { id: "b", op: "call", unit_id: b1.id, version: "1" },
          { id: "s", op: "semi_join", left: "a", right: "b", on: ["org_name"] },
        ],
      }),
    );
    const semiNested2 = build(
      compileHybridUnit({
        id: "semi_nested_2",
        title: "嵌套半关联2",
        steps: [
          { id: "a", op: "call", unit_id: hcAll.id, version: "1" },
          { id: "b", op: "call", unit_id: b2.id, version: "1" },
          { id: "s", op: "semi_join", left: "a", right: "b", on: ["org_name"] },
        ],
      }),
    );
    assert.deepEqual(Object.keys(semiNested1.uses).toSorted(), ["a.n", "b.n"]);
    assert.deepEqual(Object.keys(semiNested2.uses).toSorted(), ["a.n", "b.n"]);
    assert.equal(semiNested1.uses["b.n"]!.unit_id, b1.id);
    assert.equal(semiNested2.uses["b.n"]!.unit_id, b2.id);
    assert.equal(
      semiNested1.uses["b.n"]!.reading.result[0]?.r === "limit" &&
        semiNested1.uses["b.n"]!.reading.result[0]!.limit,
      1,
    );
    assert.equal(
      semiNested2.uses["b.n"]!.reading.result[0]?.r === "limit" &&
        semiNested2.uses["b.n"]!.reading.result[0]!.limit,
      2,
    );

    // 9. Swapping same-named semi_join targets in `diffDefinitions` preserves disambiguated refs.
    const semiBoth = (target: "hi" | "lo") =>
      compileHybridUnit({
        id: `semi_diff_${target}`,
        title: "同名半关联差异",
        steps: [
          { id: "hi", op: "call", unit_id: tierHigh.id, version: "1" },
          { id: "lo", op: "call", unit_id: tierLow.id, version: "1" },
          {
            id: "j",
            op: "left_join",
            left: "hi",
            right: "lo",
            on: ["org_name"],
            right_prefix: "r_",
          },
          { id: "s", op: "semi_join", left: "j", right: target, on: ["org_name"] },
          { id: "d", op: "derive", from: "s", cols: { r: "safe_div(n, r_n)" } },
          { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
        ],
      });
    const d1 = checkDefinition({ ...context, registry, unit: semiBoth("hi") });
    const d2 = checkDefinition({ ...context, registry, unit: semiBoth("lo") });
    if (!d1.ok || !d2.ok) assert.fail("expected valid definitions");
    const semiDiff = diffDefinitions(d1.checked, d2.checked, registry);
    const resChange = semiDiff.changes.find((c) => c.part === "result");
    assert.ok(resChange?.part === "result" && resChange.before && resChange.after);
    assert.equal(
      formatRowStep(resChange.before, { labels: semiDiff.labels.base }, "分组"),
      "仅保留在「分层人数（tier_high）」中出现的分组（按组织匹配）",
    );
    assert.equal(
      formatRowStep(resChange.after, { labels: semiDiff.labels.head }, "分组"),
      "仅保留在「分层人数（tier_low）」中出现的分组（按组织匹配）",
    );

    // 10. Deep shared UNION DAG elides oversized formula while retaining reachable leaves in O(V).
    const unionDagSteps: object[] = [
      { id: "a", op: "call", unit_id: tierHigh.id, version: "1" },
      { id: "b", op: "call", unit_id: tierLow.id, version: "1" },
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
    const startUnion = performance.now();
    const deepUnion = build(
      compileHybridUnit({ id: "deep_union_dag", title: "深层合并", steps: unionDagSteps }),
    );
    assert.ok(performance.now() - startUnion < 100);
    assert.equal(deepUnion.measures[0]!.formula.t, "elided");
    assert.ok(JSON.stringify(deepUnion).length < 40_000);
    assert.deepEqual(Object.keys(deepUnion.uses).toSorted(), ["a.n", "b.n"]);

    // 11. Direct-aggregate elided UNION keeps underlying `figures` and labels, and stays O(V) on LEFT JOIN right.
    const aggUnionSteps = (
      secondMeasure: object,
      layers: number,
      extra: object[] = [],
    ): object[] => {
      const steps: object[] = [
        staff,
        { id: "p6", op: "filter", from: "raw", where: "job_level = 'P6'" },
        { id: "p4", op: "filter", from: "raw", where: "job_level = 'P4'" },
        { ...by_org, id: "a", from: "p6", measures: { n: { ...people, title: "高职级人数" } } },
        { ...by_org, id: "b", from: "p4", measures: { n: secondMeasure } },
        { id: "u0", op: "union", inputs: ["a", "b"], mode: "all" },
      ];
      for (let i = 1; i <= layers; i++) {
        steps.push({
          id: `u${i}`,
          op: "union",
          inputs: [`u${i - 1}`, `u${i - 1}`, "b"],
          mode: "all",
        });
      }
      return [...steps, ...extra];
    };
    // Measure `buildDefinition` independently of `typeCheck` (which does separate population expansion).
    const rightChecked = typeCheck({
      ...context,
      unit: compileHybridUnit({
        id: "right_union",
        title: "右侧共享合并",
        steps: aggUnionSteps({ ...people, title: "低职级人数" }, 14, [
          {
            id: "lj",
            op: "left_join",
            left: "a",
            right: "u14",
            on: ["org_name"],
            right_prefix: "r_",
          },
          { id: "out", op: "select", from: "lj", cols: ["org_name", "r_n"] },
        ]),
      }),
    });
    if (!rightChecked.ok) assert.fail(JSON.stringify(rightChecked.diagnostics));
    const startRightUnion = performance.now();
    const directElided = DefinitionSchema.parse(buildDefinition(rightChecked.checked));
    assert.ok(performance.now() - startRightUnion < 50);
    assert.deepEqual(Object.keys(directElided.figures).toSorted(), ["a.n", "b.n"]);
    const elidedLabels = resolveLeafLabels(directElided.measures[0], directElided);
    assert.equal(elidedLabels["a.n"], "高职级人数");
    assert.equal(elidedLabels["b.n"], "低职级人数");

    // Re-aggregating over an elided UNION still resolves labels for every underlying figure.
    const reAggElided = read(
      aggUnionSteps({ ...people, title: "低职级人数" }, 7, [
        {
          id: "sum",
          op: "aggregate",
          from: "u7",
          by: [],
          measures: { total: { op: "sum", column: "n", title: "总人数" } },
        },
      ]),
    );
    const reAggLabels = resolveLeafLabels(reAggElided.measures[0], reAggElided);
    assert.equal(reAggLabels["sum.total"], "总人数");
    assert.equal(reAggLabels["a.n"], "高职级人数");
    assert.equal(reAggLabels["b.n"], "低职级人数");

    // Dual-measure diff over shared UNION preserves `affects` for both measures in linear time.
    const dualUnion = (lastBranch: "a" | "b") => {
      const steps: object[] = [
        staff,
        { id: "p6", op: "filter", from: "raw", where: "job_level = 'P6'" },
        { id: "p4", op: "filter", from: "raw", where: "job_level = 'P4'" },
        {
          ...by_org,
          id: "a",
          from: "p6",
          measures: {
            n: { ...people, title: "人数" },
            f: { op: "sum", column: "fte", title: "FTE" },
          },
        },
        {
          ...by_org,
          id: "b",
          from: "p4",
          measures: {
            n: { ...people, title: "人数" },
            f: { op: "sum", column: "fte", title: "FTE" },
          },
        },
        { id: "u0", op: "union", inputs: ["a", "b"], mode: "all" },
      ];
      for (let i = 1; i <= 10; i++) {
        steps.push({
          id: `u${i}`,
          op: "union",
          inputs: [`u${i - 1}`, `u${i - 1}`, i === 10 ? lastBranch : "b"],
          mode: "all",
        });
      }
      return compileHybridUnit({ id: `dual_u_${lastBranch}`, title: "双度量共享合并", steps });
    };
    const du1 = checkDefinition({ ...context, registry, unit: dualUnion("b") });
    const du2 = checkDefinition({ ...context, registry, unit: dualUnion("a") });
    if (!du1.ok || !du2.ok) assert.fail("expected valid dual union definitions");
    const dualDiff = diffDefinitions(du1.checked, du2.checked, registry);
    const affectedMeasures = new Set(
      dualDiff.changes.flatMap((c) => c.affects.map((a) => a.measure)),
    );
    assert.deepEqual([...affectedMeasures].toSorted(), ["f", "n"]);

    // 12. Pure-dimension cohort call (`select(org_name)` with no measure) exposes its `limit` in `semi_join`.
    const dimCohort = (id: string, limit: number) =>
      register(
        compileHybridUnit({
          id,
          title: `前${limit}组织名单`,
          space: "certified",
          status: "certified",
          steps: [
            { id: "basis", op: "call", unit_id: hcAll.id, version: "1" },
            { id: "top", op: "sort_limit", from: "basis", order: ["n desc"], limit },
            { id: "orgs", op: "select", from: "top", cols: ["org_name"] },
          ],
        }),
      );
    const dim1 = dimCohort("dim_top1", 1);
    const dim2 = dimCohort("dim_top2", 2);
    const semiDim1 = build(
      compileHybridUnit({
        id: "semi_dim1",
        title: "纯维度半关联1",
        steps: [
          { id: "a", op: "call", unit_id: hcAll.id, version: "1" },
          { id: "b", op: "call", unit_id: dim1.id, version: "1" },
          { id: "s", op: "semi_join", left: "a", right: "b", on: ["org_name"] },
        ],
      }),
    );
    const semiDim2 = build(
      compileHybridUnit({
        id: "semi_dim2",
        title: "纯维度半关联2",
        steps: [
          { id: "a", op: "call", unit_id: hcAll.id, version: "1" },
          { id: "b", op: "call", unit_id: dim2.id, version: "1" },
          { id: "s", op: "semi_join", left: "a", right: "b", on: ["org_name"] },
        ],
      }),
    );
    const limitOf = (d: Definition) =>
      Object.values(d.rows)
        .flatMap((r) => r.steps)
        .find((s) => s.r === "limit")?.limit;
    assert.equal(limitOf(semiDim1), 1);
    assert.equal(limitOf(semiDim2), 2);

    // 13. Nested diff preserves disambiguated `target_ref` when wrapped in two versions of an outer metric.
    const v1 = compileHybridUnit({
      id: "semi_wrapped",
      version: "1",
      title: "封装同名半关联",
      space: "certified",
      status: "certified",
      steps: [
        { id: "hi", op: "call", unit_id: tierHigh.id, version: "1" },
        { id: "lo", op: "call", unit_id: tierLow.id, version: "1" },
        { id: "j", op: "left_join", left: "hi", right: "lo", on: ["org_name"], right_prefix: "r_" },
        { id: "s", op: "semi_join", left: "j", right: "hi", on: ["org_name"] },
        { id: "d", op: "derive", from: "s", cols: { r: "safe_div(n, r_n)" } },
        { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
      ],
    });
    const v2 = compileHybridUnit({
      id: "semi_wrapped",
      version: "2",
      title: "封装同名半关联",
      space: "certified",
      status: "certified",
      steps: [
        { id: "hi", op: "call", unit_id: tierHigh.id, version: "1" },
        { id: "lo", op: "call", unit_id: tierLow.id, version: "1" },
        { id: "j", op: "left_join", left: "hi", right: "lo", on: ["org_name"], right_prefix: "r_" },
        { id: "s", op: "semi_join", left: "j", right: "lo", on: ["org_name"] },
        { id: "d", op: "derive", from: "s", cols: { r: "safe_div(n, r_n)" } },
        { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
      ],
    });
    registry.register(v1);
    registry.register(v2);
    const outerV = (version: "1" | "2") =>
      compileHybridUnit({
        id: `outer_semi_${version}`,
        title: "外层调用",
        steps: [{ id: "inner", op: "call", unit_id: "semi_wrapped", version }],
      });
    const od1 = checkDefinition({ ...context, registry, unit: outerV("1") });
    const od2 = checkDefinition({ ...context, registry, unit: outerV("2") });
    if (!od1.ok || !od2.ok) assert.fail("expected valid wrapped definitions");
    const wrappedDiff = diffDefinitions(od1.checked, od2.checked, registry);
    const wrappedRes = wrappedDiff.changes.find((c) => c.part === "result");
    assert.ok(wrappedRes?.part === "result" && wrappedRes.before && wrappedRes.after);
    assert.equal(
      formatRowStep(wrappedRes.before, { labels: wrappedDiff.labels.base }, "分组"),
      "仅保留在「分层人数（tier_high）」中出现的分组（按组织匹配）",
    );
    assert.equal(
      formatRowStep(wrappedRes.after, { labels: wrappedDiff.labels.head }, "分组"),
      "仅保留在「分层人数（tier_low）」中出现的分组（按组织匹配）",
    );

    // 14. Direct `Top1` and its pure pass-through wrapper share identical `identityOf`.
    const wrapTop1 = register(
      compileHybridUnit({
        id: "wrap_hc_top1",
        title: "封装榜首人数",
        space: "certified",
        status: "certified",
        steps: [{ id: "inner", op: "call", unit_id: hcTop1.id, version: "1" }],
      }),
    );
    const bothTop1 = build(
      compileHybridUnit({
        id: "both_top1",
        title: "直接与封装对照",
        steps: [
          { id: "direct", op: "call", unit_id: hcTop1.id, version: "1" },
          { id: "wrapped", op: "call", unit_id: wrapTop1.id, version: "1" },
          {
            id: "j",
            op: "left_join",
            left: "direct",
            right: "wrapped",
            on: ["org_name"],
            right_prefix: "w_",
          },
          { id: "d", op: "derive", from: "j", cols: { r: "safe_div(w_n, n)" } },
          { id: "out", op: "select", from: "d", cols: ["org_name", "r"] },
        ],
      }),
    );
    assert.equal(identityOf(bothTop1, "direct.n"), identityOf(bothTop1, "wrapped.n"));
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
