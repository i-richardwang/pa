import assert from "node:assert/strict";
import { afterAll, describe, test } from "bun:test";
import {
  compileAggregateShorthand,
  expandAggregateShorthand,
} from "../src/engine/aggregate_shorthand.ts";
import { logicDigest, unitIdentity } from "../src/engine/digest.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import { certify, UnitRegistry } from "../src/engine/lifecycle.ts";
import { extractPolicy } from "../src/engine/policy.ts";
import { censorScopes, projectRunFacts } from "../src/engine/run_facts.ts";
import { checkDefinition, typeCheckAnalysis } from "../src/engine/type_checker.ts";
import { composeView } from "../src/engine/view.ts";
import { agentHandoff, columnDefinition } from "../src/protocol/card.ts";
import { AggregateShorthandSchema, HybridUnitSchema } from "../src/protocol/hybrid_shape.ts";
import { columnTitles, DefinitionSchema } from "../src/protocol/reading.ts";
import { KernelError } from "../src/protocol/types.ts";
import {
  isLocalMetricRef,
  isLocalUnitId,
  LOCAL_UNIT_ID_PREFIX,
  versionLabel,
  ViewMetricRefSchema,
} from "../src/protocol/view_spec.ts";
import { buildFixture, plain, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());
const NOV = { kind: "point", at: "2026-11" } as const;

function baseRegistry() {
  const registry = new UnitRegistry();
  registry.register(
    compileHybridUnit({
      id: "official_headcount",
      title: "官方在职人数",
      primary_measure: "headcount",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "result",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
          },
        },
      ],
    }),
  );
  return registry;
}

function catchKernel(fn: () => unknown): KernelError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof KernelError, String(error));
    return error;
  }
  assert.fail("expected KernelError");
}

describe("local metric references & versionLabel", () => {
  test("identity comes strictly from explicit ref.local, never from unit_id regex guessing", () => {
    assert.equal(LOCAL_UNIT_ID_PREFIX, "local_");
    assert.equal(isLocalUnitId("local_0123abcd"), true);
    assert.equal(isLocalUnitId("metric_0123abcd"), false);

    assert.equal(isLocalMetricRef({ local: true }), true);
    assert.equal(isLocalMetricRef({}), false);

    // Even a synthetic-looking id without `local: true` is NOT local, and any id with `local: true` IS local.
    assert.equal(versionLabel({ local: true, version: "1" }), "临时版");
    assert.equal(versionLabel({ version: "1" }), "v1");
    assert.equal(
      versionLabel({
        ...ViewMetricRefSchema.parse({ unit_id: "metric_deadbeef" }),
        version: "2",
      }),
      "v2",
    );
    assert.equal(
      versionLabel({
        ...ViewMetricRefSchema.parse({ unit_id: "custom_inline", local: true }),
        version: "1",
      }),
      "临时版",
    );
    assert.ok(!ViewMetricRefSchema.safeParse({ unit_id: "local_x", local: false }).success);
  });

  test("local flag propagates through composeView, reading, columnDefinition, columnTitles and agentHandoff", async () => {
    const registry = baseRegistry();
    const env = {
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
    };
    const localRev = compileAggregateShorthand(
      {
        id: "local_high_perf",
        version: "1",
        aggregate: {
          title: "高绩效人数",
          source: "staff_snapshot",
          time: "at(clock)",
          where: "perf_rating = 'A'",
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
          },
        },
      },
      env,
    );
    const localRegistry = registry.overlay(localRev.unit);
    const composed = composeView({
      catalog: fx.catalog,
      registry: localRegistry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
      view: {
        id: "view_00000001",
        title: "混合视图",
        space: "personal",
        metrics: [
          { unit_id: "official_headcount" },
          { unit_id: "local_high_perf", local: true, as: "high_perf_hc" },
        ],
        group_by: ["org_name"],
      },
    });
    DefinitionSchema.parse(composed.reading);
    assert.equal(columnDefinition(composed, "headcount")?.local, undefined);
    assert.equal(columnDefinition(composed, "high_perf_hc")?.local, true);

    // Distinct same-titled uses tell apart official vs local via versionLabel ("临时版").
    const titles = columnTitles([
      { ...composed.reading.uses.headcount!, title: "人数", measure_title: "人数" },
      { ...composed.reading.uses.high_perf_hc!, title: "人数", measure_title: "人数" },
    ]);
    assert.equal(titles[0], "人数（官方认证）");
    assert.equal(titles[1], "人数（探索草稿）");

    // When status and titles match, versionLabel separates official v1 from local 临时版.
    const sameStatus = columnTitles([
      {
        ...composed.reading.uses.headcount!,
        title: "人数",
        measure_title: "人数",
        status: "draft",
      },
      {
        ...composed.reading.uses.high_perf_hc!,
        title: "人数",
        measure_title: "人数",
        status: "draft",
      },
    ]);
    assert.deepEqual(sameStatus, ["人数（v1）", "人数（临时版）"]);

    const ran = await executeUnit({
      instance: fx.instance,
      catalog: fx.catalog,
      registry: localRegistry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
      unit: composed.unit,
      params: composed.params,
      clock: NOV,
    });
    assert.ok(ran.ok, JSON.stringify(!ran.ok && ran.diagnostics));
    const runFacts = projectRunFacts(ran.result, censorScopes(ran.result.checked)).run_facts;
    const handoff = agentHandoff({
      view_spec: composed.view_spec,
      run_id: "run_local_1",
      trust_badge: composed.trust_badge,
      title: composed.view_spec.title,
      clock: NOV,
      publication_version: fx.manifest.vintage,
      effective_watermarks: ran.result.meta.effective_watermarks,
      columns: ran.result.columns,
      rows: ran.result.rows,
      meta: ran.result.meta,
      reading: composed.reading,
      run_facts: runFacts,
    });
    assert.equal(handoff.metrics[0]?.local, undefined);
    assert.equal(handoff.metrics[1]?.local, true);
    assert.deepEqual(
      handoff.metrics.map((m) => [m.unit_id, versionLabel(m)]),
      [
        ["official_headcount", "v1"],
        ["local_high_perf", "临时版"],
      ],
    );
  });
});

describe("single-source aggregate shorthand", () => {
  test("mechanically desugars to a valid, formattable and certifiable CanonicalHybridUnit", async () => {
    const expanded = expandAggregateShorthand(
      {
        title: "A 绩效占比",
        source: "staff_snapshot",
        time: "at(clock)",
        where: "job_level IN ('P5', 'P6')",
        measures: {
          a_rate: {
            op: "safe_ratio",
            title: "A 绩效占比",
            value_unit: "percent",
            numerator: {
              op: "count_distinct",
              column: "employee_id",
              where: "perf_rating = 'A'",
              title: "A 绩效人数",
            },
            denominator: {
              op: "count_distinct",
              column: "employee_id",
              title: "总人数",
            },
          },
        },
      },
      { id: "p5_p6_a_rate" },
    );

    HybridUnitSchema.parse(expanded);
    assert.equal(expanded.primary_measure, "a_rate");
    assert.deepEqual(expanded.params, []);
    assert.deepEqual(
      expanded.steps.map((s) => [s.id, s.op]),
      [
        ["base", "scan"],
        ["filtered", "filter"],
        ["result", "aggregate"],
      ],
    );
    assert.equal(expanded.output, "result");

    const registry = baseRegistry();
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };
    const rev = compileAggregateShorthand(
      {
        id: "p5_p6_a_rate",
        version: "1",
        aggregate: {
          title: "A 绩效占比",
          source: "staff_snapshot",
          time: "at(clock)",
          where: "job_level IN ('P5', 'P6')",
          measures: {
            a_rate: {
              op: "safe_ratio",
              title: "A 绩效占比",
              value_unit: "percent",
              numerator: {
                op: "count_distinct",
                column: "employee_id",
                where: "perf_rating = 'A'",
                title: "A 绩效人数",
              },
              denominator: {
                op: "count_distinct",
                column: "employee_id",
                title: "总人数",
              },
            },
          },
        },
      },
      env,
    );

    // Format round-trip & certification work identically to authored Hybrid units.
    assert.deepEqual(compileHybridUnit(formatHybridUnit(rev.unit)), rev.unit);
    const sealed = certify(rev.unit, { version: "1", validation: env });
    assert.ok(sealed.ok, JSON.stringify(!sealed.ok && sealed.diagnostics));

    // Red line 3 verification: global `where` filters rows first, measure `where` stays inside numerator.
    const manual = compileHybridUnit(expanded);
    const [shorthandRun, manualRun] = await Promise.all([
      executeUnit({
        instance: fx.instance,
        ...env,
        unit: rev.unit,
        group_by: ["org_name"],
        clock: NOV,
      }),
      executeUnit({
        instance: fx.instance,
        ...env,
        unit: manual,
        group_by: ["org_name"],
        clock: NOV,
      }),
    ]);
    assert.ok(shorthandRun.ok && manualRun.ok);
    assert.deepEqual(plain(shorthandRun.result.rows), plain(manualRun.result.rows));
    assert.ok(plain(shorthandRun.result.rows).length > 0);
  });

  test("omitting where omits the filter step and based_on computes derived lineage and diff", () => {
    const expanded = expandAggregateShorthand({
      title: "在职人数",
      source: "staff_snapshot",
      time: "at(clock)",
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    });
    assert.deepEqual(
      expanded.steps.map((s) => [s.id, s.op]),
      [
        ["base", "scan"],
        ["result", "aggregate"],
      ],
    );

    const registry = baseRegistry();
    registry.register(
      compileHybridUnit({
        id: "official_overall_hc",
        title: "官方总体人数",
        primary_measure: "headcount",
        status: "certified",
        space: "certified",
        params: [],
        steps: [
          { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
          {
            id: "result",
            op: "aggregate",
            from: "base",
            by: ["group_by"],
            measures: {
              headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
            },
          },
        ],
      }),
    );
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };

    // Identical calculation & interface to official parent is rejected (no zero-diff derivation).
    const sameErr = catchKernel(() =>
      compileAggregateShorthand(
        {
          id: "local_same",
          version: "1",
          aggregate: {
            title: "相同在职人数",
            source: "staff_snapshot",
            time: "at(clock)",
            measures: {
              headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
            },
            based_on: { unit_id: "official_overall_hc", version: "1" },
          },
        },
        env,
      ),
    );
    assert.equal(sameErr.diagnostics[0]?.code, "LIFECYCLE_INVALID");

    // Different population produces derived status, lineage, and calculation diff.
    const derived = compileAggregateShorthand(
      {
        id: "local_senior_hc",
        version: "1",
        aggregate: {
          title: "高绩效在职人数",
          source: "staff_snapshot",
          time: "at(clock)",
          where: "perf_rating = 'A'",
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "高绩效在职人数" },
          },
          based_on: { unit_id: "official_headcount", version: "1" },
        },
      },
      env,
    );
    assert.equal(derived.unit.status, "derived");
    assert.deepEqual(derived.unit.lineage, {
      parent_id: "official_headcount",
      parent_version: "1",
    });
    assert.equal(derived.diff?.equivalence, "calculation");
  });

  test("enforces governance red lines 1, 2, 3: explicit time, explicit measure op, and safe_ratio.where rejection", () => {
    // Red line 1: never guess `time`.
    for (const bad of [
      { title: "无时间", source: "staff_snapshot", measures: { n: { op: "count" } } },
      { title: "空时间", source: "staff_snapshot", time: "   ", measures: { n: { op: "count" } } },
      {
        title: "对象时间",
        source: "staff_snapshot",
        time: { mode: "at", point: "clock" },
        measures: { n: { op: "count" } },
      },
    ]) {
      assert.equal(AggregateShorthandSchema.safeParse(bad).success, false);
      const err = catchKernel(() => expandAggregateShorthand(bad));
      assert.equal(err.diagnostics[0]?.code, "SYNTAX_ERROR");
    }

    // Red line 2: never guess count vs count_distinct or missing column.
    for (const badMeasures of [
      {},
      { n: "count(*)" },
      { n: { column: "employee_id" } },
      { n: { op: "count_distinct" } },
      { n: { op: "sum" } },
    ]) {
      const err = catchKernel(() =>
        expandAggregateShorthand({
          title: "非法度量",
          source: "staff_snapshot",
          time: "at(clock)",
          measures: badMeasures,
        }),
      );
      assert.equal(err.diagnostics[0]?.code, "SYNTAX_ERROR");
    }

    // Red line 3: safe_ratio cannot carry top-level where.
    const ratioErr = catchKernel(() =>
      expandAggregateShorthand({
        title: "非法比率",
        source: "staff_snapshot",
        time: "at(clock)",
        measures: {
          r: {
            op: "safe_ratio",
            where: "perf_rating = 'A'",
            numerator: { op: "count" },
            denominator: { op: "count" },
          },
        },
      }),
    );
    assert.equal(ratioErr.diagnostics[0]?.code, "SYNTAX_ERROR");
  });

  test("enforces governance red line 4: rejects strict_anonymous and entity_survival, and aligns org_aggregate across YAML aggregate, tool aggregate and manual steps", async () => {
    const registry = baseRegistry();
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };

    const surveyErr = catchKernel(() =>
      compileAggregateShorthand(
        {
          id: "local_survey",
          version: "1",
          aggregate: {
            title: "问卷人数",
            source: "enps_survey",
            time: "latest_on_or_before(clock)",
            measures: { n: { op: "count", title: "答卷数" } },
          },
        },
        env,
      ),
    );
    assert.equal(surveyErr.diagnostics[0]?.code, "STRICT_ANONYMOUS_FILTER_FORBIDDEN");
    assert.match(surveyErr.diagnostics[0]!.suggestion, /survey_summarize/);

    const survivalErr = catchKernel(() =>
      compileAggregateShorthand(
        {
          id: "local_surv",
          version: "1",
          aggregate: {
            title: "存续人数",
            source: "employment_survival",
            time: "at(clock)",
            measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
          },
        },
        env,
      ),
    );
    assert.equal(survivalErr.diagnostics[0]?.code, "SURVIVAL_REQUIRES_SCOPED_ANCHOR");
    assert.match(survivalErr.diagnostics[0]!.suggestion, /attach_survival/);

    // org_aggregate single-period sum behaves identically across YAML aggregate, tool aggregate, and manual steps.
    const planMeasure = {
      n: {
        op: "sum" as const,
        column: "planned_headcount",
        title: "编制",
        quantity: "stock" as const,
      },
    };
    const yamlPlan = compileHybridUnit({
      id: "yaml_plan",
      title: "编制数",
      primary_measure: "n",
      aggregate: { source: "headcount_plan", time: "at(clock)", measures: planMeasure },
    });
    const toolPlan = compileAggregateShorthand(
      {
        id: "tool_plan",
        version: "1",
        aggregate: {
          title: "编制数",
          source: "headcount_plan",
          time: "at(clock)",
          measures: planMeasure,
        },
      },
      env,
    );
    const manualPlan = compileHybridUnit({
      id: "manual_plan",
      title: "编制数",
      primary_measure: "n",
      steps: [
        { id: "base", op: "scan", source: "headcount_plan", time: "at(clock)" },
        { id: "result", op: "aggregate", from: "base", by: ["group_by"], measures: planMeasure },
      ],
    });
    const yamlChecked = checkDefinition({ ...env, unit: yamlPlan });
    const manualChecked = checkDefinition({ ...env, unit: manualPlan });
    assert.ok(yamlChecked.ok && manualChecked.ok);
    assert.equal(
      logicDigest(toolPlan.unit, registry, fx.catalog),
      logicDigest(manualPlan, registry, fx.catalog),
    );
    assert.equal(
      logicDigest(yamlPlan, registry, fx.catalog),
      logicDigest(manualPlan, registry, fx.catalog),
    );
    assert.deepEqual(unitIdentity(yamlChecked.checked), unitIdentity(manualChecked.checked));
    const [rYaml, rTool, rManual] = await Promise.all(
      [yamlPlan, toolPlan.unit, manualPlan].map((u) =>
        executeUnit({ instance: fx.instance, ...env, unit: u, group_by: ["org_name"], clock: NOV }),
      ),
    );
    assert.ok(rYaml.ok && rTool.ok && rManual.ok);
    assert.deepEqual(plain(rYaml.result.rows), plain(rManual.result.rows));
    assert.deepEqual(plain(rTool.result.rows), plain(rManual.result.rows));
    assert.ok(plain(rTool.result.rows).length === 2);

    // Cross-period stock sum on org_aggregate enforces additivity across all three entry points.
    const ytdYaml = compileHybridUnit({
      id: "ytd_yaml_plan",
      title: "跨期编制",
      primary_measure: "n",
      aggregate: {
        source: "headcount_plan",
        time: "during(start_of_year(clock), clock)",
        measures: planMeasure,
      },
    });
    const ytdTool = compileAggregateShorthand(
      {
        id: "ytd_tool_plan",
        version: "1",
        aggregate: {
          title: "跨期编制",
          source: "headcount_plan",
          time: "during(start_of_year(clock), clock)",
          measures: planMeasure,
        },
      },
      env,
    );
    const ytdManual = compileHybridUnit({
      id: "ytd_manual_plan",
      title: "跨期编制",
      primary_measure: "n",
      steps: [
        {
          id: "base",
          op: "scan",
          source: "headcount_plan",
          time: "during(start_of_year(clock), clock)",
        },
        { id: "result", op: "aggregate", from: "base", by: ["group_by"], measures: planMeasure },
      ],
    });
    for (const u of [ytdYaml, ytdTool.unit, ytdManual]) {
      const blocked = typeCheckAnalysis({ ...env, unit: u, clock: NOV, group_by: [] });
      assert.ok(!blocked.ok && blocked.diagnostics.some((d) => d.code === "ADDITIVITY_VIOLATION"));
      const okPeriod = typeCheckAnalysis({ ...env, unit: u, clock: NOV, group_by: ["plan_month"] });
      assert.ok(okPeriod.ok, JSON.stringify(!okPeriod.ok && okPeriod.diagnostics));
    }

    // Restricted column on org_aggregate fails uniformly with ACCESS_UNAUTHORIZED without leaking column title.
    const noPlanColViewer = {
      ...VIEWERS.all,
      sources: { headcount_plan: ["org_name"] },
    };
    const restrictedToolErr = catchKernel(() =>
      compileAggregateShorthand(
        {
          id: "restricted_col_plan",
          version: "1",
          aggregate: {
            title: "受限列编制",
            source: "headcount_plan",
            time: "at(clock)",
            measures: planMeasure,
          },
        },
        { ...env, viewer: noPlanColViewer },
      ),
    );
    assert.equal(restrictedToolErr.diagnostics[0]?.code, "ACCESS_UNAUTHORIZED");
    assert.doesNotMatch(JSON.stringify(restrictedToolErr.diagnostics), /计划编制/);
    for (const u of [yamlPlan, manualPlan]) {
      const res = checkDefinition({ ...env, viewer: noPlanColViewer, unit: u });
      assert.ok(!res.ok && res.diagnostics[0]?.code === "ACCESS_UNAUTHORIZED");
      assert.doesNotMatch(JSON.stringify(res.diagnostics), /计划编制/);
    }

    // Policy-revoked org_aggregate fails uniformly across all three entry points.
    const basePolicy = extractPolicy(fx.catalog);
    const { headcount_plan: _removedPlan, ...withoutPlan } = basePolicy.sources;
    const policyWithoutPlan = { sources: withoutPlan };
    const revokedErr = catchKernel(() =>
      compileAggregateShorthand(
        {
          id: "revoked_plan",
          version: "1",
          aggregate: {
            title: "撤权编制",
            source: "headcount_plan",
            time: "at(clock)",
            measures: planMeasure,
          },
        },
        { ...env, policy: policyWithoutPlan },
      ),
    );
    assert.equal(revokedErr.diagnostics[0]?.code, "REFERENCE_UNKNOWN");
    for (const u of [yamlPlan, manualPlan]) {
      const res = checkDefinition({ ...env, policy: policyWithoutPlan, unit: u });
      assert.ok(!res.ok && res.diagnostics[0]?.code === "REFERENCE_UNKNOWN");
    }
  });

  test("unauthorized viewers receive ACCESS_UNAUTHORIZED without leaking restricted source metadata", () => {
    const registry = baseRegistry();
    const limitedViewer = {
      ...VIEWERS.all,
      sources: { staff_snapshot: ["org_name", "perf_rating"] },
    };
    for (const source of ["enps_survey", "employment_survival", "headcount_plan"]) {
      const err = catchKernel(() =>
        compileAggregateShorthand(
          {
            id: `local_${source}`,
            version: "1",
            aggregate: {
              title: "探查",
              source,
              time: "at(clock)",
              measures: { n: { op: "count", title: "数" } },
            },
          },
          { catalog: fx.catalog, registry, viewer: limitedViewer, manifest: fx.manifest },
        ),
      );
      assert.equal(err.diagnostics[0]?.code, "ACCESS_UNAUTHORIZED", source);
      assert.doesNotMatch(err.diagnostics[0]!.message, /问卷|存续|编制/);
    }
  });

  test("multiple local shorthands compose alongside official metrics via multi-unit overlay", async () => {
    const registry = baseRegistry();
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };
    const revA = compileAggregateShorthand(
      {
        id: "local_perf_a",
        version: "1",
        aggregate: {
          title: "绩效 A 人数",
          source: "staff_snapshot",
          time: "at(clock)",
          where: "perf_rating = 'A'",
          measures: {
            perf_a: { op: "count_distinct", column: "employee_id", title: "A 绩效人数" },
          },
        },
      },
      env,
    );
    const revB = compileAggregateShorthand(
      {
        id: "local_term_vol",
        version: "1",
        aggregate: {
          title: "主动离职人数",
          source: "terminations",
          time: "during(start_of_year(clock), clock)",
          where: "leave_type = 'voluntary'",
          measures: {
            vol_leaves: { op: "count_distinct", column: "employee_id", title: "主动离职人数" },
          },
        },
      },
      env,
    );
    const localRegistry = registry.overlay([revA.unit, revB.unit]);
    const view = composeView({
      catalog: fx.catalog,
      registry: localRegistry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
      view: {
        id: "view_multi_local",
        title: "官方与多局部并排",
        space: "personal",
        metrics: [
          { unit_id: "official_headcount" },
          { unit_id: "local_perf_a", local: true },
          { unit_id: "local_term_vol", local: true },
        ],
        group_by: ["org_name"],
      },
    });
    const ran = await executeUnit({
      instance: fx.instance,
      catalog: fx.catalog,
      registry: localRegistry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
      unit: view.unit,
      params: view.params,
      clock: NOV,
    });
    assert.ok(ran.ok, JSON.stringify(!ran.ok && ran.diagnostics));
    const rows = plain(ran.result.rows);
    assert.ok(rows.length >= 2);
    for (const row of rows) {
      assert.ok(typeof row.headcount === "number" && row.headcount > 0);
      assert.ok(typeof row.perf_a === "number");
      assert.ok(typeof row.vol_leaves === "number");
    }
  });

  test("P2-1: aggregate shorthand and standard scan return uniform ACCESS_UNAUTHORIZED for unauthorized/missing/policy-removed sources", () => {
    const registry = baseRegistry();
    const limitedViewer = {
      ...VIEWERS.all,
      sources: { staff_snapshot: ["org_name", "perf_rating"] },
    };
    const basePolicy = extractPolicy(fx.catalog);
    const { promotions: _removed, ...keptSources } = basePolicy.sources;
    const narrowedPolicy = { sources: keptSources };

    // For a scoped viewer, unauthorized existing sources, nonexistent sources (without watermarks),
    // and policy-removed sources outside their grant are indistinguishable: all yield ACCESS_UNAUTHORIZED.
    for (const source of [
      "enps_survey",
      "employment_survival",
      "headcount_plan",
      "totally_nonexistent_source",
      "promotions",
    ]) {
      const aggErr = catchKernel(() =>
        compileAggregateShorthand(
          {
            id: `local_probe_${source}`,
            version: "1",
            aggregate: {
              title: "探查",
              source,
              time: "at(clock)",
              measures: { n: { op: "count", title: "数" } },
            },
          },
          {
            catalog: fx.catalog,
            policy: narrowedPolicy,
            registry,
            viewer: limitedViewer,
            manifest: fx.manifest,
          },
        ),
      );
      assert.equal(aggErr.diagnostics[0]?.code, "ACCESS_UNAUTHORIZED", `aggregate:${source}`);
      assert.doesNotMatch(aggErr.diagnostics[0]!.message, /问卷|存续|编制|水位线|目录|策略/);

      const scanUnit = compileHybridUnit({
        id: `scan_probe_${source}`,
        title: "探查",
        steps: [
          { id: "base", op: "scan", source, time: "at(clock)" },
          { id: "result", op: "aggregate", from: "base", by: [], measures: { n: { op: "count" } } },
        ],
      });
      for (const clock of [{ kind: "latest" as const }, NOV]) {
        const res = typeCheckAnalysis({
          unit: scanUnit,
          catalog: fx.catalog,
          policy: narrowedPolicy,
          registry,
          viewer: limitedViewer,
          manifest: fx.manifest,
          clock,
        });
        assert.equal(res.ok, false, `scan:${source}:${clock.kind}`);
        if (!res.ok) {
          assert.equal(
            res.diagnostics[0]?.code,
            "ACCESS_UNAUTHORIZED",
            `scan:${source}:${clock.kind}`,
          );
          assert.doesNotMatch(res.diagnostics[0]!.message, /问卷|存续|编制|水位线|目录|策略/);
        }
      }
    }

    // For a viewer whose grant covers the source (e.g. VIEWERS.all), nonexistent and policy-removed
    // sources uniformly yield REFERENCE_UNKNOWN instead of CLOCK_INVALID.
    for (const source of ["totally_nonexistent_source", "promotions"]) {
      const aggErr = catchKernel(() =>
        compileAggregateShorthand(
          {
            id: `local_open_${source}`,
            version: "1",
            aggregate: {
              title: "探查",
              source,
              time: "at(clock)",
              measures: { n: { op: "count", title: "数" } },
            },
          },
          {
            catalog: fx.catalog,
            policy: narrowedPolicy,
            registry,
            viewer: VIEWERS.all,
            manifest: fx.manifest,
          },
        ),
      );
      assert.equal(aggErr.diagnostics[0]?.code, "REFERENCE_UNKNOWN", `open-agg:${source}`);

      const scanUnit = compileHybridUnit({
        id: `scan_open_${source}`,
        title: "探查",
        steps: [
          { id: "base", op: "scan", source, time: "at(clock)" },
          { id: "result", op: "aggregate", from: "base", by: [], measures: { n: { op: "count" } } },
        ],
      });
      const res = typeCheckAnalysis({
        unit: scanUnit,
        catalog: fx.catalog,
        policy: narrowedPolicy,
        registry,
        viewer: VIEWERS.all,
        manifest: fx.manifest,
        clock: { kind: "latest" },
      });
      assert.equal(res.ok, false);
      if (!res.ok)
        assert.equal(res.diagnostics[0]?.code, "REFERENCE_UNKNOWN", `open-scan:${source}`);
    }
  });
});
