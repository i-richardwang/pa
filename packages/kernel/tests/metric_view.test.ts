import assert from "node:assert/strict";
import { after, test } from "node:test";
import { classifyPinIntent, pinsForIntent } from "../src/protocol/console.ts";
import { buildExploreGuide } from "../src/engine/instructions.ts";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import { composeView } from "../src/engine/view.ts";
import { crystallize, unfold, UnitRegistry } from "../src/engine/lifecycle.ts";
import { defineCatalog } from "../src/engine/catalog.ts";
import { executeUnit, type ExecuteInput } from "../src/engine/executor.ts";
import { extractPolicy } from "../src/engine/policy.ts";
import { logicDigest } from "../src/engine/digest.ts";
import { NarrativeReportSchema } from "../src/protocol/card.ts";
import { parseUnit, type AnalysisUnit } from "../src/engine/ir.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import { ViewSpecSchema, type ViewSpec } from "../src/protocol/view_spec.ts";
import { buildFixture, plain, retention18mUnit, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());
const registry = new UnitRegistry();
const ctx = {
  catalog: fx.catalog,
  registry,
  viewer: VIEWERS.all,
  manifest: fx.manifest,
  instance: fx.instance,
  clock: { kind: "point", at: "2026-11" } as const,
};
const metric = (id: string, title: string, primary_measure: string, steps: unknown[]) =>
  registry.register(
    compileHybridUnit({
      id,
      title,
      domain: "  规模  ",
      primary_measure,
      space: "certified",
      status: "certified",
      params: [{ name: "dims", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps,
    }),
  );
const scan = { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" };
const total = metric("population", "在册人数", "people", [
  scan,
  {
    id: "counted",
    op: "aggregate",
    from: "raw",
    by: ["param(dims)"],
    measures: {
      people: { op: "count_distinct", column: "employee_id", title: "人数" },
      extra: { op: "count" },
    },
  },
]);
metric("answers", "答卷量", "responses", [
  {
    id: "answer",
    op: "survey_summarize",
    source: "enps_survey",
    time: "latest_on_or_before(clock)",
    by: ["param(dims)"],
    measures: { responses: { op: "count", title: "答卷数" } },
  },
]);
const call = { op: "call", unit_id: total.id, version: "1", args: { dims: "param(dims)" } };
const share = metric("share", "人数占比", "share", [
  { ...call, id: "part" },
  { ...call, id: "all_groups", args: { dims: [] } },
  {
    id: "joined",
    op: "left_join",
    left: "part",
    right: "all_groups",
    on: [],
    right_prefix: "all_",
  },
  {
    id: "calc",
    op: "derive",
    from: "joined",
    cols: {
      share: {
        expr: "CASE WHEN all_people IS NOT NULL THEN coalesce(people, 0) / all_people ELSE NULL END",
        title: "人数占比",
      },
    },
  },
  { id: "clean", op: "select", from: "calc", cols: ["param(dims)", "share"] },
]);
const outer = metric("percent", "百分比", "pct", [
  { ...call, id: "ratio", unit_id: share.id },
  {
    id: "calc",
    op: "derive",
    from: "ratio",
    cols: { pct: { expr: "share * 100", title: "百分比" } },
  },
]);
function compose(
  metrics: ViewSpec["metrics"],
  options: Partial<ViewSpec> = {},
  catalog = fx.catalog,
) {
  return composeView({
    registry,
    catalog,
    view: { id: "summary", title: "概览", space: "personal", metrics, ...options },
  });
}
async function run(unit: AnalysisUnit, opts: Partial<ExecuteInput> = {}) {
  const result = await executeUnit({ ...ctx, unit, ...opts });
  if (!result.ok) assert.fail(JSON.stringify(result.diagnostics));
  NarrativeReportSchema.parse(result.result.narrative);
  return result.result;
}
const population = { unit_id: total.id };
const answers = { unit_id: "answers" };
const slice = { column: "org_name", op: "eq", value: "Org A" } as const;

test("metric metadata survives lifecycle operations and only the output contract changes logic", () => {
  assert.equal(total.domain, "规模");
  assert.deepEqual(compileHybridUnit(formatHybridUnit(total)), total);
  assert.equal(unfold(share, registry).primary_measure, "share");
  const digest = (unit: AnalysisUnit) => logicDigest(unit, registry, fx.catalog);
  assert.equal(digest({ ...total, domain: "另一域" }), digest(total));
  assert.notEqual(digest({ ...total, primary_measure: "extra" }), digest(total));
  for (const domain of ["  ", "字".repeat(61)])
    assert.throws(() => parseUnit({ ...total, domain }), /GRAPH_INVALID/);
  assert.throws(() => parseUnit({ ...total, primary_measure: "bad name" }), /GRAPH_INVALID/);
  for (const primary_measure of ["org_name", "missing", "constructor"]) {
    const r = typeCheck({ ...ctx, unit: { ...total, primary_measure } });
    assert.ok(!r.ok && r.diagnostics.some((d) => d.code === "GRAPH_INVALID"));
  }
  const copy = parseUnit({
    ...total,
    id: "copy",
    title: "副本",
    status: "draft",
    space: "personal",
  });
  const sealed = crystallize(copy, {
    version: "2",
    lift_params: [],
    validation: ctx,
    domain: "  数量 ",
    primary_measure: "extra",
  });
  assert.ok(sealed.ok);
  assert.equal(sealed.unit.domain, "数量");
  assert.equal(sealed.unit.primary_measure, "extra");
});

test("a lone metric keeps every measure, drill lineage, derived diff and trust precedence", async () => {
  const single = compose([population], { group_by: [] });
  assert.equal(single.metric?.unit, total);
  assert.equal(single.unit.id, single.view_spec.id);
  const direct = await run(single.unit, single);
  const out = direct.checked.output.type;
  assert.ok(out.layer === "cohort" && out.drill_source);
  assert.equal(direct.rows.length, 1);
  assert.deepEqual(
    direct.columns.map((c) => c.key),
    ["people", "extra"],
  );
  const derived = registry.register(
    compileHybridUnit({
      ...formatHybridUnit(total),
      id: "subset",
      title: "局部人数",
      status: "derived",
      space: "personal",
      lineage: { parent_id: total.id, parent_version: total.version },
      steps: [
        formatHybridUnit(total).steps[0],
        { op: "filter", id: "scope", from: "raw", where: "org_name = 'Org A'" },
        { ...formatHybridUnit(total).steps[1], from: "scope" },
      ],
    }),
  );
  const d = compose([{ unit_id: derived.id }]);
  assert.equal(d.metric?.unit, derived);
  assert.equal(d.trust_badge, "derived");
  const report = (await run(d.unit, d)).narrative;
  assert.match(report.caliber.diff_highlight!, /Org A/);
  const mixed = compose([answers, { unit_id: derived.id }]);
  assert.equal(mixed.trust_badge, "derived");
  assert.equal(
    (await run(mixed.unit, mixed)).narrative.caliber.diff_highlight,
    report.caliber.diff_highlight,
  );
  const draft = registry.register({ ...total, id: "explore", status: "draft", space: "personal" });
  assert.equal(compose([{ unit_id: draft.id }, answers]).trust_badge, "draft");
  const fixed = registry.register(
    compileHybridUnit({
      id: "fixed",
      steps: [
        scan,
        { id: "a", op: "aggregate", from: "raw", by: [], measures: { n: { op: "count" } } },
      ],
    }),
  );
  assert.throws(
    () => compose([{ unit_id: fixed.id }], { group_by: ["org_name"] }),
    /PARAM_INVALID/,
  );
  assert.throws(() => compose([{ ...population, params: { dims: [] } }]), /PARAM_INVALID/);
  assert.throws(() => compose([{ unit_id: "constructor" }]), /REFERENCE_UNKNOWN/);
  assert.throws(() => compose([population, population]), /COLUMN_CONFLICT/);
  assert.ok(!ViewSpecSchema.safeParse({ ...single.view_spec, metrics: [] }).success);
});

test("mixed attribution, primary projection, prototype-safe aliases and survey slicing", async () => {
  const view = compose([answers, { ...population, as: "constructor" }], {
    filters: [{ column: "org_name", op: "in", values: ["Org A"] }],
  });
  assert.equal(view.trust_badge, "certified");
  assert.deepEqual(view.metric_contexts, { responses: "问卷组织", constructor: "月末快照组织" });
  const result = await run(view.unit, view);
  assert.deepEqual(
    result.columns.map((c) => c.key),
    ["org_name", "responses", "constructor"],
  );
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]!.org_name!.value, "Org A");
  const card = result.narrative.caliber;
  assert.deepEqual(
    card.metrics.map((m) => m.org_context),
    ["问卷组织", "月末快照组织"],
  );
  assert.match(card.time_and_org, /问卷组织.*月末快照组织/);
  assert.equal(card.filters.length, 1);
  assert.match(card.notices.join(), /强匿名/);
  assert.equal(card.watermarks.length, 2);
  assert.ok(
    !NarrativeReportSchema.safeParse({ ...result.narrative, caliber: { ...card, extra: 1 } })
      .success,
  );
});

test("unsupported, restricted and closed-domain filters fail closed for every reference", () => {
  for (const filter of [
    { ...slice, op: "neq" as const },
    { ...slice, column: "tenure_band" },
    { column: "score", op: "eq" as const, value: 8 },
  ])
    assert.throws(
      () => compose([answers], { filters: [filter] }),
      /STRICT_ANONYMOUS_FILTER_FORBIDDEN/,
    );
  assert.throws(
    () => compose([population, answers], { filters: [{ ...slice, column: "job_level" }] }),
    /REFERENCE_UNKNOWN.*答卷量/,
  );
  assert.throws(
    () => compose([population], { filters: [{ ...slice, column: "constructor" }] }),
    /REFERENCE_UNKNOWN/,
  );
  const catalog = structuredClone(fx.catalog);
  catalog.sources.staff_snapshot!.columns.org_name!.ordered_values = ["Org A", "Org B"];
  assert.throws(
    () => compose([population], { filters: [{ ...slice, value: "unknown" }] }, catalog),
    /DOMAIN_VIOLATION/,
  );
  assert.throws(
    () =>
      composeView({
        ...ctx,
        view: {
          id: "private_view",
          title: "筛选",
          space: "personal",
          metrics: [population],
          filters: [{ ...slice, column: "perf_rating" }],
        },
      }),
    /SENSITIVITY_UNAUTHORIZED/,
  );
});

test("filtered nested shares preserve the global denominator and recursive reader formulas", async () => {
  const baseline = await run(outer);
  const view = compose([{ unit_id: outer.id, as: "percentage" }], {
    group_by: ["org_name"],
    filters: [slice],
  });
  const result = await run(view.unit, view);
  const value = plain(result.rows)[0]!.percentage;
  assert.equal(value, plain(baseline.rows).find((row) => row.org_name === "Org A")!.pct);
  assert.ok(Number(value) > 0 && Number(value) < 100);
  for (const r of [result, baseline]) {
    const card = r.narrative.caliber;
    const m = card.metrics.find((x) => x.title === "百分比")!;
    assert.equal(m.formula, "「人数占比」 × 100");
    assert.equal(m.refs[0]?.children?.[0]?.unit_id, total.id);
    assert.match(m.refs[0]!.summary, /「在册人数」 ÷ 「在册人数」（整体）（无有效基数时为空）/);
    assert.doesNotMatch(
      JSON.stringify(card),
      /依次取首个非空值|会话级|全部组织权限|实名字段|left_join/,
    );
    assert.equal(card.scope.length, 1);
    assert.deepEqual(card.notices, []);
    assert.equal(card.exploration_stages, undefined);
    assert.ok(r.narrative.steps.length > 5);
  }
});

test("a metric called without its dimensions reads as one overall figure", async () => {
  const headcount = { op: "count_distinct", column: "employee_id" };
  const rate = registry.register(
    compileHybridUnit({
      id: "senior_rate",
      title: "高职级占比",
      version: "1",
      status: "certified",
      space: "certified",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["param(group_by)"],
          measures: {
            rate: {
              op: "safe_ratio",
              numerator: { ...headcount, where: "job_level = 'P8'" },
              denominator: headcount,
            },
          },
        },
      ],
    }),
  );
  const call = (id: string, group_by: string[]) => ({
    id,
    op: "call",
    unit_id: rate.id,
    version: "1",
    args: { group_by },
  });
  const gap = compileHybridUnit({
    id: "rate_gap",
    title: "占比差",
    steps: [
      call("each", ["org_name"]),
      call("all", []),
      { id: "both", op: "left_join", left: "each", right: "all", on: [], right_prefix: "all_" },
      { id: "out", op: "derive", from: "both", cols: { gap: "rate - all_rate" } },
    ],
  });
  const metric = (await run(gap)).narrative.caliber.metrics.find((m) => m.key === "gap")!;
  assert.equal(metric.formula, "「高职级占比」 − 「高职级占比」（整体）");
  const [each, all] = metric.refs.map((r) => r.summary);
  assert.equal(all, `（${each}）（整体）`);
});

test("reader stages, material notices and generic admission rules", async () => {
  const result = await run(retention18mUnit());
  assert.ok(result.narrative.caliber.exploration_stages!.length >= 2);
  assert.ok(result.meta.censored_counts.some((c) => c.count));
  assert.match(result.narrative.caliber.notices.join(), /右删失/);
  // Several observation points are each accounted for, in the same words as the step.
  const series = await run(retention18mUnit(), {
    clock: { kind: "series", points: ["2026-10", "2026-11"] },
  });
  const [october, november] = series.meta.censored_counts.map((c) => c.count);
  const text = `未成熟样本（2026-10：${october} 条；2026-11：${november} 条）`;
  const { caliber, steps } = series.narrative;
  assert.ok(caliber.notices.some((n) => n.endsWith(text)));
  assert.ok(steps.some((s) => s.includes(text)));
  const catalog = structuredClone(fx.catalog);
  const source = catalog.sources.staff_snapshot!;
  source.columns.employee_type!.title = "是否属于常规范围";
  if (source.default_predicate?.kind === "binary")
    source.default_predicate.right = { kind: "lit", value: "否" };
  const r = await run(
    { ...total, status: "draft", space: "personal" },
    { catalog, viewer: VIEWERS.orgB },
  );
  assert.deepEqual(r.narrative.caliber.scope, ["不含常规范围"]);
  assert.match(r.narrative.caliber.notices.join(), /Org B/);
  assert.equal(r.narrative.caliber.exploration_stages?.length, 2);
});

test("four references share one scan and denominator, with exact cell agreement", async () => {
  const metrics = [0, 1, 2, 3].map((i) => ({ unit_id: share.id, as: `share_${i}` }));
  const view = compose(metrics);
  assert.equal(
    view.unit.nodes.filter((n) => n.op === "call").length,
    4,
    "unfiltered multi-metric view preserves clean op:call nodes",
  );
  const result = await run(view.unit, view);
  const expected = await run(share);
  assert.equal(result.sql.match(/read_parquet\(/g)?.length, 1);
  assert.equal(result.sql.match(/count\(DISTINCT/g)?.length, 2);
  assert.equal(result.sql.match(/"[^"]+__all_groups__counted" AS \(/g)?.length, 1);
  assert.equal(result.rows.length, expected.rows.length);
  for (const [i, row] of result.rows.entries()) {
    assert.deepEqual(row.org_name, expected.rows[i]!.org_name);
    for (const { as } of metrics) assert.deepEqual(row[as], expected.rows[i]!.share);
  }
  const shareCard = result.narrative.caliber.metrics[0]!;
  assert.match(shareCard.formula, /「在册人数」 ÷ 「在册人数」（整体）/);
  assert.equal(shareCard.refs.length, 2);
});

test("survey share-denominator late filters respect anti-differencing and live policy revocation", async () => {
  const surveyShare = metric("survey_share", "答卷占比", "s_share", [
    { ...call, id: "part", unit_id: "answers" },
    { ...call, id: "all_a", unit_id: "answers", args: { dims: [] } },
    {
      id: "joined",
      op: "left_join",
      left: "part",
      right: "all_a",
      on: [],
      right_prefix: "all_",
    },
    {
      id: "calc",
      op: "derive",
      from: "joined",
      cols: { s_share: { expr: "safe_div(responses, all_responses)", title: "答卷占比" } },
    },
    { id: "clean", op: "select", from: "calc", cols: ["param(dims)", "s_share"] },
  ]);
  const fullShare = await run(surveyShare);
  const sliced = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      id: "survey_share_eq",
      title: "单组织答卷占比",
      space: "personal",
      metrics: [{ unit_id: surveyShare.id }],
      group_by: ["org_name"],
      filters: [slice],
    },
  });
  const slicedResult = await run(sliced.unit, sliced);
  assert.deepEqual(
    slicedResult.rows,
    fullShare.rows.filter((row) => row.org_name?.value === "Org A"),
  );
  assert.throws(
    () =>
      composeView({
        registry,
        catalog: fx.catalog,
        view: {
          id: "survey_share_neq",
          title: "排除筛选阻断",
          space: "personal",
          metrics: [{ unit_id: surveyShare.id }],
          group_by: ["org_name"],
          filters: [{ column: "org_name", op: "neq", value: "Org A" }],
        },
      }),
    /STRICT_ANONYMOUS_FILTER_FORBIDDEN/,
  );
  const basePolicy = extractPolicy(fx.catalog);
  const narrowedPolicy = {
    sources: {
      ...basePolicy.sources,
      enps_survey: {
        ...basePolicy.sources.enps_survey!,
        strict_slice_keys: ["department_id"],
      },
    },
  };
  assert.throws(
    () =>
      composeView({
        registry,
        catalog: fx.catalog,
        policy: narrowedPolicy,
        view: {
          id: "revoked_survey_filter",
          title: "吊销切片筛选阻断",
          space: "personal",
          metrics: [{ unit_id: surveyShare.id }],
          group_by: ["department_id"],
          filters: [slice],
        },
      }),
    /STRICT_ANONYMOUS_FILTER_FORBIDDEN/,
  );
  assert.throws(
    () =>
      composeView({
        registry,
        catalog: fx.catalog,
        policy: narrowedPolicy,
        view: {
          id: "revoked_survey_group",
          title: "吊销切片分组阻断",
          space: "personal",
          metrics: [{ unit_id: surveyShare.id }],
          group_by: ["org_name"],
          filters: [slice],
        },
      }),
    /STRICT_ANONYMOUS_GROUP_FORBIDDEN/,
  );
});

test("fixed view dimensions cannot be overridden per branch, unmarked metrics retain their measures", async () => {
  const bundle = registry.register({ ...total, id: "bundle", primary_measure: undefined });
  const result = compose([{ unit_id: bundle.id }, answers], { group_by: [] });
  assert.ok(result.unit.params.every((p) => p.type !== "dimensions"));
  assert.deepEqual(
    (await run(result.unit, result)).columns.map((c) => c.key),
    ["people", "extra", "responses"],
  );
  assert.throws(() => compose([{ unit_id: bundle.id, as: "only" }]), /PARAM_INVALID/);
  const invalid = registry.register({
    ...total,
    id: "invalid_primary",
    primary_measure: "constructor",
  });
  const nested = compileHybridUnit({
    steps: [{ ...call, id: "nested", unit_id: invalid.id, args: { dims: [] } }],
  });
  const r = typeCheck({ ...ctx, unit: nested });
  assert.ok(!r.ok && r.diagnostics.some((d) => d.code === "GRAPH_INVALID"));
});

test("reader caliber uses declared entity nouns for pseudonymized/anonymous keys, availability guards, upstream derive source, and column descriptions", async () => {
  const catalog = defineCatalog({
    entity_labels: { employee: "员工", enps_response: "答卷人" },
    sources: {
      ...fx.catalog.sources,
      staff_snapshot: {
        ...fx.catalog.sources.staff_snapshot!,
        columns: {
          ...fx.catalog.sources.staff_snapshot!.columns,
          org_name: {
            ...fx.catalog.sources.staff_snapshot!.columns.org_name!,
            title: "组织归属",
            description: "默认按组织口径归属，不等同于部门树节点",
          },
          employee_id: {
            ...fx.catalog.sources.staff_snapshot!.columns.employee_id!,
            title: "工号",
          },
        },
      },
      enps_survey: {
        ...fx.catalog.sources.enps_survey!,
        columns: {
          ...fx.catalog.sources.enps_survey!.columns,
          response_id: {
            ...fx.catalog.sources.enps_survey!.columns.response_id!,
            title: "答卷人匿名编码",
          },
        },
      },
    },
  });
  assert.match(
    catalog.sources.staff_snapshot!.columns.org_name!.description!,
    /默认按组织口径归属/,
  );

  const noPiiViewer = {
    ...VIEWERS.all,
    capabilities: { ...VIEWERS.all.capabilities, pii_drilldown: false },
  };
  const dedupeGuarded = metric("dedupe_guarded", "高潜基数", "hp_base", [
    { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
    { id: "d", op: "dedupe", from: "s", by: ["employee_id"], order: ["snapshot_month desc"] },
    {
      id: "agg",
      op: "aggregate",
      from: "d",
      by: ["param(dims)"],
      measures: {
        assessed: { op: "count", column: "employee_type", title: "盘点覆盖" },
        raw_cnt: { op: "count_distinct", column: "employee_id" },
      },
    },
    {
      id: "guarded",
      op: "derive",
      from: "agg",
      cols: {
        hp_base: {
          expr: "CASE WHEN assessed > 0 THEN raw_cnt ELSE NULL END",
          title: "高潜基数",
        },
      },
    },
    { id: "out", op: "select", from: "guarded", cols: ["param(dims)", "hp_base"] },
  ]);
  const dedupeRes = await run(dedupeGuarded, { catalog, viewer: noPiiViewer });
  assert.equal(dedupeRes.columns[0]?.title, "组织归属");
  assert.equal(dedupeRes.narrative.caliber.metrics[0]?.formula, "员工人数（无盘点覆盖时为空）");
  assert.ok(
    dedupeRes.narrative.caliber.exploration_stages?.some(
      (s) => s.stage === "追踪观测" && s.detail === "按「工号」去重锁定分析队列",
    ),
  );
  assert.ok(
    dedupeRes.narrative.caliber.exploration_stages?.some(
      (s) => s.stage === "汇总计算" && s.detail.includes("计算「高潜基数」"),
    ),
  );

  const rightDerived = metric("right_derived", "问卷答卷数", "resp_cnt", [
    { id: "left_base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
    {
      id: "left_agg",
      op: "aggregate",
      from: "left_base",
      by: ["param(dims)"],
      measures: { base_n: { op: "count" } },
    },
    {
      id: "right_agg",
      op: "survey_summarize",
      source: "enps_survey",
      time: "latest_on_or_before(clock)",
      by: ["param(dims)"],
      measures: {
        raw_resp: { op: "count_distinct", column: "response_id" },
      },
    },
    {
      id: "joined",
      op: "left_join",
      left: "left_agg",
      right: "right_agg",
      on: ["param(dims)"],
      org_attribution: "left",
    },
    {
      id: "calc",
      op: "derive",
      from: "joined",
      cols: { resp_cnt: { expr: "coalesce(raw_resp, 0)", title: "问卷答卷数" } },
    },
    { id: "out", op: "select", from: "calc", cols: ["param(dims)", "resp_cnt"] },
  ]);
  const rightRes = await run(rightDerived, { catalog, viewer: noPiiViewer });
  const rm = rightRes.narrative.caliber.metrics[0]!;
  assert.equal(rm.formula, "答卷人数");
  assert.equal(rm.source, catalog.sources.enps_survey!.title);
  assert.equal(rm.time_window, "截至观察时点最新一期");
});

test("single-metric Top N preserves certification, drill lineage and the original reader formula", async () => {
  const direct = await run(total);
  const sort = [{ column: "people", direction: "asc" }] as const;
  const view = compose([population], { sort: [...sort], limit: 1 });
  assert.equal(view.trust_badge, "certified");
  assert.equal(view.unit.status, "certified");
  assert.equal(view.unit.output, "sorted");
  assert.deepEqual(view.unit.nodes.at(-1), {
    id: "sorted",
    op: "sort_limit",
    input: "result",
    order_by: sort,
    limit: 1,
  });
  const result = await run(view.unit, view);
  const output = result.checked.output.type;
  assert.ok(output.layer === "cohort" && output.drill_source);
  assert.deepEqual(output.drill_source.output_to_group, { org_name: "org_name" });
  assert.equal(result.rows.length, 1);
  assert.equal(
    result.rows[0]!.people!.value,
    Math.min(...plain(direct.rows).map((r) => Number(r.people))),
  );
  // Ordering and limiting a lone metric never drops its secondary measures.
  assert.deepEqual(
    result.columns.map((c) => c.key),
    direct.columns.map((c) => c.key),
  );
  assert.deepEqual(result.narrative.caliber.metrics, direct.narrative.caliber.metrics);
  const filtered = compose([population], { filters: [slice], sort: [...sort] });
  assert.deepEqual(
    (await run(filtered.unit, filtered)).columns.map((c) => c.key),
    direct.columns.map((c) => c.key),
  );

  const nested = compose([{ unit_id: outer.id }], { limit: 1 });
  const metric = (await run(nested.unit, nested)).narrative.caliber.metrics.find(
    (m) => m.key === outer.primary_measure,
  )!;
  assert.equal(metric.formula, "「人数占比」 × 100");
  assert.equal(metric.refs[0]?.unit_id, share.id);
});

test("multi-metric sorting uses projected aliases and ranks masked survey counts last", async () => {
  const metrics = [population, { ...answers, as: "votes" }];
  const options = {
    group_by: ["department_id"],
    sort: [
      { column: "votes", direction: "asc" },
      { column: "department_id", direction: "desc" },
    ],
  } satisfies Partial<ViewSpec>;
  const view = compose(metrics, options);
  assert.equal(view.trust_badge, "certified");
  assert.equal(view.unit.status, "certified");
  const result = await run(view.unit, view);
  assert.match(result.sql, /"votes" ASC NULLS LAST/);
  assert.equal(result.rows.at(-1)?.department_id?.value, "D12");
  assert.deepEqual(result.rows.at(-1)?.votes, { value: null, suppressed: true });
  const visible = result.rows.slice(0, -1);
  assert.ok(visible.length > 1 && visible.every((r) => Number(r.votes?.value) >= 5));
  const top = compose(metrics, { ...options, limit: 2 });
  assert.deepEqual((await run(top.unit, top)).rows, visible.slice(0, 2));
  assert.deepEqual(
    result.narrative.caliber.metrics.map((m) => m.key),
    ["people", "votes"],
  );
});

test("limit alone takes the largest primary measure independently at each clock point", async () => {
  const points = ["2026-09", "2026-10", "2026-11"];
  const clock = { kind: "series", points } as const;
  const view = compose([{ ...population, as: "size" }], { clock, sort: [], limit: 1 });
  const result = await run(view.unit, { ...view, clock });
  const all = plain((await run(total, { clock })).rows);
  assert.deepEqual(
    plain(result.rows).map((r) => [r.__clock_label, r.size]),
    points.map((p) => [
      p,
      Math.max(...all.filter((r) => r.__clock_label === p).map((r) => Number(r.people))),
    ]),
  );
});

test("dimension-only results default to ascending order on the first group", async () => {
  const groups = registry.register(
    compileHybridUnit({
      id: "group_names",
      steps: [
        scan,
        {
          id: "a",
          op: "aggregate",
          from: "raw",
          by: ["org_name"],
          measures: { n: { op: "count" } },
        },
        { id: "names", op: "select", from: "a", cols: ["org_name"] },
      ],
    }),
  );
  const view = compose([{ unit_id: groups.id }], { limit: 1 });
  assert.deepEqual(plain((await run(view.unit, view)).rows), [{ org_name: "Org A" }]);
});

test("view ordering rejects unknown, unprojected and pre-alias columns and invalid limits", () => {
  const single = compose([population], { sort: [] });
  assert.equal(single.unit.output, "result");
  for (const column of ["missing", "extra", "people", "__clock_label"])
    assert.throws(
      () => compose([{ ...population, as: "size" }], { sort: [{ column, direction: "asc" }] }),
      /REFERENCE_UNKNOWN/,
    );
  for (const limit of [0, 201, 1.5])
    assert.throws(() => compose([population], { limit }), /PARAM_INVALID/);
  assert.equal(compose([population], { limit: 200 }).view_spec.limit, 200);
  assert.ok(
    !ViewSpecSchema.safeParse({
      ...single.view_spec,
      sort: [{ column: "people", direction: "up" }],
    }).success,
  );
});

test("primary titles and fixed dimensions agree across direct and wrapped views", async () => {
  const fixed = registry.register(
    compileHybridUnit({
      id: "fixed_people",
      title: "固定分组人数",
      primary_measure: "people",
      steps: [
        scan,
        {
          id: "counted",
          op: "aggregate",
          from: "raw",
          by: ["org_name"],
          measures: { people: { op: "count_distinct", column: "employee_id" } },
        },
      ],
    }),
  );
  const projection = compose([population, answers]).unit.nodes.find((n) => n.id === "m_0");
  assert.ok(projection?.op === "select");
  assert.deepEqual(projection.columns.at(-1), { column: "people" });
  const refs = [{ unit_id: fixed.id }];
  const plain = compose(refs, { group_by: ["org_name"] });
  assert.equal(plain.metric?.unit, fixed);
  for (const view of [plain, compose(refs, { limit: 1 }), compose(refs, { filters: [slice] })]) {
    const result = await run(view.unit, { params: view.params });
    assert.equal(result.columns.find((c) => c.key === "people")?.title, fixed.title);
    assert.equal(result.narrative.caliber.metrics[0]?.title, fixed.title);
  }
  for (const group_by of [[], ["job_level"], ["org_name", "job_level"]])
    assert.throws(() => compose(refs, { group_by }), /org_name/);
});

test("shared pin presets round-trip resolved and stored modes for every trust badge", () => {
  for (const badge of ["draft", "derived", "certified"] as const) {
    const live = pinsForIntent("live", badge);
    assert.equal(live.logic_mode, badge === "certified" ? "follow" : "pinned");
    assert.equal(classifyPinIntent(live, badge), "live");
    assert.equal(
      classifyPinIntent({ ...live, logic_mode: "follow" }, badge),
      badge === "certified" ? "live" : "custom",
    );
    assert.equal(classifyPinIntent({ ...live, clock_mode: "trial" }, badge), "custom");
    assert.equal(classifyPinIntent(pinsForIntent("snapshot", badge), badge), "snapshot");
  }
  const guide = buildExploreGuide();
  assert.match(guide, /sample_params/);
  assert.doesNotMatch(guide, /organization_name/);
});

test("an unknown presentation hint is dropped instead of failing the view", () => {
  const view = ViewSpecSchema.parse({
    id: "hinted",
    title: "概览",
    space: "personal",
    metrics: [population],
    presentation: { default_view: "table", sort_by: "people", sort_dir: "desc" },
  });
  assert.deepEqual(view.presentation, { default_view: "table" });
});
