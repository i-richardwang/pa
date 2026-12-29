import assert from "node:assert/strict";
import { afterAll, describe, test } from "bun:test";
import { compileAggregateShorthand } from "../src/engine/aggregate_shorthand.ts";
import { buildDefinition } from "../src/engine/definition.ts";
import { diffDefinitions } from "../src/engine/diff.ts";
import { logicDigest, unitIdentity } from "../src/engine/digest.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { extractPolicy } from "../src/engine/policy.ts";
import { renderMetricSql } from "../src/engine/reference_sql.ts";
import { checkDefinition, typeCheckAnalysis } from "../src/engine/type_checker.ts";
import { AggregateShorthandSchema } from "../src/protocol/hybrid_shape.ts";
import { KernelError } from "../src/protocol/types.ts";
import { buildFixture, plain, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());
const NOV = { kind: "point", at: "2026-11" } as const;
const SQL_BINDING = { point: { label: "2026-11", date: "2026-11-30" } };

function catchKernel(fn: () => unknown): KernelError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof KernelError, String(error));
    return error;
  }
  assert.fail("expected KernelError");
}

function buildRegistry() {
  const registry = new UnitRegistry();
  const units = [
    compileHybridUnit({
      id: "staff_count",
      title: "在职人数",
      primary_measure: "headcount",
      status: "certified",
      space: "certified",
      aggregate: {
        source: "staff_snapshot",
        time: "at(clock)",
        measures: {
          headcount: {
            op: "count_distinct",
            column: "employee_id",
            title: "在职人数",
            quantity: "stock",
          },
        },
      },
    }),
    compileHybridUnit({
      id: "staff_by_level_param",
      title: "指定职级人数",
      primary_measure: "headcount",
      status: "certified",
      space: "certified",
      params: [{ name: "level", type: "string", title: "职级", default: "P6" }],
      aggregate: {
        source: "staff_snapshot",
        time: "at(clock)",
        where: "job_level = param(level)",
        measures: {
          headcount: {
            op: "count_distinct",
            column: "employee_id",
            title: "指定职级人数",
            quantity: "stock",
          },
        },
      },
    }),
    compileHybridUnit({
      id: "ytd_leavers_count",
      title: "年内离职人数",
      primary_measure: "leaver_count",
      status: "certified",
      space: "certified",
      aggregate: {
        source: "terminations",
        time: "during(start_of_year(clock), clock)",
        measures: {
          leaver_count: {
            op: "count_distinct",
            column: "employee_id",
            title: "年内离职人数",
            quantity: "flow",
          },
        },
      },
    }),
  ];
  for (const unit of units) registry.register(unit);
  return registry;
}

describe("select with computed output columns", () => {
  test("desugars to identical IR semantics, digest, reading, diff, SQL and execution as derive -> select", async () => {
    const registry = buildRegistry();
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };

    const manual = compileHybridUnit({
      id: "high_perf_share_manual",
      title: "高绩效占比",
      primary_measure: "share",
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: {
            total: { op: "count_distinct", column: "employee_id", title: "总人数" },
            top: {
              op: "count_distinct",
              column: "employee_id",
              where: "perf_rating = 'A'",
              title: "高绩效人数",
            },
          },
        },
        {
          id: "out_derive",
          op: "derive",
          from: "agg",
          cols: {
            share: {
              expr: "safe_div(top, total)",
              title: "高绩效占比",
              quantity: "rate",
              value_unit: "percent",
            },
          },
        },
        {
          id: "out",
          op: "select",
          from: "out_derive",
          cols: ["group_by", "total as base_n", "share"],
        },
      ],
    });

    const compact = compileHybridUnit({
      id: "high_perf_share_compact",
      title: "高绩效占比",
      primary_measure: "share",
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: {
            total: { op: "count_distinct", column: "employee_id", title: "总人数" },
            top: {
              op: "count_distinct",
              column: "employee_id",
              where: "perf_rating = 'A'",
              title: "高绩效人数",
            },
          },
        },
        {
          id: "out",
          op: "select",
          from: "agg",
          cols: [
            "group_by",
            "total as base_n",
            {
              as: "share",
              expr: "safe_div(top, total)",
              title: "高绩效占比",
              quantity: "rate",
              value_unit: "percent",
            },
          ],
        },
      ],
    });

    // Omitting output defaults to the authored select step (which follows its synthetic derive).
    assert.equal(compact.output, "out");
    assert.equal(compact.nodes.at(-1)?.id, "out");

    const manualChecked = checkDefinition({ ...env, unit: manual });
    const compactChecked = checkDefinition({ ...env, unit: compact });
    assert.ok(manualChecked.ok && compactChecked.ok);

    assert.equal(
      logicDigest(compact, registry, fx.catalog),
      logicDigest(manual, registry, fx.catalog),
    );
    assert.deepEqual(unitIdentity(compactChecked.checked), unitIdentity(manualChecked.checked));
    assert.equal(
      buildDefinition(compactChecked.checked).fp,
      buildDefinition(manualChecked.checked).fp,
    );
    const diff = diffDefinitions(manualChecked.checked, compactChecked.checked, registry);
    assert.equal(diff.changes.length, 0);
    assert.deepEqual(
      renderMetricSql(compactChecked.checked, SQL_BINDING).blocks.map((b) => b.text),
      renderMetricSql(manualChecked.checked, SQL_BINDING).blocks.map((b) => b.text),
    );
    assert.deepEqual(compileHybridUnit(formatHybridUnit(compact)), compact);

    const [r1, r2] = await Promise.all([
      executeUnit({
        instance: fx.instance,
        ...env,
        unit: manual,
        group_by: ["org_name"],
        clock: NOV,
      }),
      executeUnit({
        instance: fx.instance,
        ...env,
        unit: compact,
        group_by: ["org_name"],
        clock: NOV,
      }),
    ]);
    assert.ok(r1.ok && r2.ok);
    assert.deepEqual(plain(r2.result.rows), plain(r1.result.rows));
    assert.deepEqual(
      r2.result.columns.map((c) => c.key),
      ["org_name", "base_n", "share"],
    );
  });

  test("preserves value_unit and k-anonymity suppression through computed select", async () => {
    const registry = buildRegistry();
    const policy = extractPolicy(fx.catalog);
    policy.sources.staff_snapshot!.k_anonymity = 5;
    const env = {
      catalog: fx.catalog,
      policy,
      registry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
    };

    const unit = compileHybridUnit({
      id: "k_guarded_computed_select",
      title: "匿名保护计算投影",
      primary_measure: "share",
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: {
            total: { op: "count_distinct", column: "employee_id", title: "总人数" },
            top: {
              op: "count_distinct",
              column: "employee_id",
              where: "perf_rating = 'A'",
              title: "高绩效人数",
            },
          },
        },
        {
          id: "out",
          op: "select",
          from: "agg",
          cols: [
            "group_by",
            {
              as: "share",
              expr: "safe_div(top, total)",
              title: "高绩效占比",
              quantity: "rate",
              value_unit: "percent",
            },
          ],
        },
      ],
    });
    const ran = await executeUnit({
      instance: fx.instance,
      ...env,
      unit,
      group_by: ["department_id"],
      clock: NOV,
    });
    assert.ok(ran.ok, JSON.stringify(!ran.ok && ran.diagnostics));
    const shareCol = ran.result.columns.find((c) => c.key === "share");
    assert.equal(shareCol?.value_unit, "percent");
    assert.equal(shareCol?.suppressible, true);
    // D12 has only 4 employees (< k=5), so its computed share must stay suppressed.
    const d12 = ran.result.rows.find((r) => r.department_id?.value === "D12");
    assert.ok(d12 && d12.share?.suppressed === true && d12.share?.value === null);
  });

  test("structural sealing (P2-8): synthetic derive ids never hijack dangling output/from/input/join/union refs or collide with chained suffixes", () => {
    const scanStep = { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" };
    const aggStep = {
      id: "agg",
      op: "aggregate",
      from: "base",
      by: ["group_by"],
      measures: { n: { op: "count" } },
    };
    const computedOut = {
      id: "out",
      op: "select",
      from: "agg",
      cols: ["group_by", { as: "doubled", expr: "n * 2", title: "双倍" }],
    };

    // 1. Dangling explicit `output: "out_derive"` must NOT bind to synthetic derive of `out`.
    const danglingOutput = catchKernel(() =>
      compileHybridUnit({
        id: "dangling_output",
        title: "悬空输出",
        steps: [scanStep, aggStep, computedOut],
        output: "out_derive",
      }),
    );
    assert.equal(danglingOutput.diagnostics[0]?.code, "GRAPH_INVALID");

    // 2. Forward and backward dangling `from` / `input` references to `out_derive`.
    for (const steps of [
      [
        scanStep,
        aggStep,
        { id: "early", op: "filter", from: "out_derive", where: "n > 0" },
        computedOut,
      ],
      [
        scanStep,
        aggStep,
        computedOut,
        { id: "late", op: "filter", input: "out_derive", where: "n > 0" },
      ],
    ]) {
      const err = catchKernel(() =>
        compileHybridUnit({ id: "dangling_from", title: "悬空上游", steps }),
      );
      assert.equal(err.diagnostics[0]?.code, "GRAPH_INVALID");
    }

    // 3. Join ops (left_join, inner_join, full_join, semi_join, anti_join) with dangling left or right.
    for (const joinOp of [
      "left_join",
      "inner_join",
      "full_join",
      "semi_join",
      "anti_join",
    ] as const) {
      for (const pair of [
        { left: "out_derive", right: "agg" },
        { left: "agg", right: "out_derive" },
      ]) {
        const err = catchKernel(() =>
          compileHybridUnit({
            id: `dangling_${joinOp}`,
            title: "悬空关联",
            steps: [
              scanStep,
              aggStep,
              computedOut,
              { id: "j", op: joinOp, ...pair, on: ["group_by"] },
            ],
            output: "out",
          }),
        );
        assert.equal(
          err.diagnostics[0]?.code,
          "GRAPH_INVALID",
          `${joinOp}:${JSON.stringify(pair)}`,
        );
      }
    }

    // 4. Union branch referencing dangling `out_derive`.
    const danglingUnion = catchKernel(() =>
      compileHybridUnit({
        id: "dangling_union",
        title: "悬空合并",
        steps: [
          scanStep,
          aggStep,
          computedOut,
          { id: "u", op: "union", inputs: ["out", "out_derive"], mode: "all" },
        ],
        output: "u",
      }),
    );
    assert.equal(danglingUnion.diagnostics[0]?.code, "GRAPH_INVALID");

    // 5. Chained suffix collisions (`out_derive` and `out_derive_2` already used -> chooses `out_derive_3`).
    const chained = compileHybridUnit({
      id: "chained_collision",
      title: "连续碰撞",
      steps: [
        { id: "out_derive", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "out_derive_2",
          op: "aggregate",
          from: "out_derive",
          by: ["group_by"],
          measures: { n: { op: "count" } },
        },
        {
          id: "out",
          op: "select",
          from: "out_derive_2",
          cols: ["group_by", { as: "doubled", expr: "n * 2", title: "双倍" }],
        },
      ],
    });
    const chainedIds = chained.nodes.map((n) => n.id);
    assert.equal(new Set(chainedIds).size, chainedIds.length);
    assert.ok(chainedIds.includes("out_derive_3"));
    assert.equal(chained.output, "out");

    // 6. Multiple computed selects in one unit expand deterministically without colliding.
    const multi = compileHybridUnit({
      id: "multi_computed_select",
      title: "多次计算投影",
      steps: [
        scanStep,
        aggStep,
        {
          id: "step1",
          op: "select",
          from: "agg",
          cols: ["group_by", "n", { as: "doubled", expr: "n * 2", title: "双倍" }],
        },
        {
          id: "step2",
          op: "select",
          from: "step1",
          cols: ["group_by", { as: "plus_one", expr: "doubled + 1", title: "加一" }],
        },
      ],
    });
    assert.deepEqual(
      multi.nodes.map((n) => [n.id, n.op]),
      [
        ["base", "scan"],
        ["agg", "aggregate"],
        ["step1_derive", "derive"],
        ["step1", "select"],
        ["step2_derive", "derive"],
        ["step2", "select"],
      ],
    );
    assert.equal(multi.output, "step2");

    // 7. Raw `nodes` IR goes straight to validateUnit/topoSort without re-expanding.
    const rawIr = compileHybridUnit({
      id: "raw_nodes_ir",
      title: "直接 IR",
      nodes: [
        {
          id: "base",
          op: "scan",
          source: "staff_snapshot",
          time: { mode: "at", point: { kind: "clock" } },
        },
        {
          id: "agg",
          op: "aggregate",
          input: "base",
          group_by: [],
          with_group_by: true,
          measures: { n: { op: "count" } },
        },
        {
          id: "out",
          op: "select",
          input: "agg",
          pass_group_by: true,
          columns: [{ column: "n" }],
        },
      ],
      output: "out",
    });
    assert.equal(rawIr.nodes.length, 3);
    assert.equal(rawIr.output, "out");
  });

  test("rejects malformed computed select items, column conflicts and same-step cross-references", () => {
    const registry = buildRegistry();
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };

    const badItems: unknown[] = [
      { column: "n", as: "x", expr: "n + 1" },
      { expr: "n + 1" },
      { as: "BadCase", expr: "n + 1" },
      { as: "group_by", expr: "n + 1" },
      { as: "x", expr: "   " },
      { as: "x", expr: "n + 1", unit: "percent" },
    ];
    for (const item of badItems) {
      const err = catchKernel(() =>
        compileHybridUnit({
          steps: [
            { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
            {
              id: "agg",
              op: "aggregate",
              from: "base",
              by: ["group_by"],
              measures: { n: { op: "count" } },
            },
            { id: "out", op: "select", from: "agg", cols: ["group_by", item] },
          ],
        }),
      );
      assert.equal(err.diagnostics[0]?.code, "SYNTAX_ERROR", JSON.stringify(item));
    }

    // Duplicate computed alias in the same select step.
    const dupComputed = catchKernel(() =>
      compileHybridUnit({
        steps: [
          { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
          {
            id: "agg",
            op: "aggregate",
            from: "base",
            by: ["group_by"],
            measures: { n: { op: "count" } },
          },
          {
            id: "out",
            op: "select",
            from: "agg",
            cols: ["group_by", { as: "x", expr: "n + 1" }, { as: "x", expr: "n + 2" }],
          },
        ],
      }),
    );
    assert.equal(dupComputed.diagnostics[0]?.code, "SYNTAX_ERROR");

    // Shadowing an upstream column violates derive immutability (COLUMN_CONFLICT).
    const shadowed = compileHybridUnit({
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: { n: { op: "count" } },
        },
        { id: "out", op: "select", from: "agg", cols: ["group_by", { as: "n", expr: "n * 2" }] },
      ],
    });
    const checkedShadow = checkDefinition({ ...env, unit: shadowed });
    assert.ok(
      !checkedShadow.ok && checkedShadow.diagnostics.some((d) => d.code === "COLUMN_CONFLICT"),
    );

    // Plain rename colliding with a computed column in the same select step -> COLUMN_CONFLICT.
    const aliasCollision = compileHybridUnit({
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: { n: { op: "count" } },
        },
        {
          id: "out",
          op: "select",
          from: "agg",
          cols: ["group_by", "n as x", { as: "x", expr: "n * 2" }],
        },
      ],
    });
    const checkedCollision = checkDefinition({ ...env, unit: aliasCollision });
    assert.ok(
      !checkedCollision.ok &&
        checkedCollision.diagnostics.some((d) => d.code === "COLUMN_CONFLICT"),
    );

    // Two computed columns in the same select step cannot cross-reference each other (matches derive).
    const crossRef = compileHybridUnit({
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: { n: { op: "count" } },
        },
        {
          id: "out",
          op: "select",
          from: "agg",
          cols: ["group_by", { as: "a", expr: "n * 2" }, { as: "b", expr: "a + 1" }],
        },
      ],
    });
    const checkedCross = checkDefinition({ ...env, unit: crossRef });
    assert.ok(
      !checkedCross.ok && checkedCross.diagnostics.some((d) => d.code === "REFERENCE_UNKNOWN"),
    );
  });
});

describe("unified compileHybridUnit normalization and aggregate parameter inheritance", () => {
  test("unit-level aggregate supports params and matches manual scan -> filter -> aggregate", async () => {
    const registry = buildRegistry();
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };

    const viaAggregate = compileHybridUnit({
      id: "param_agg",
      title: "参数聚合",
      primary_measure: "n",
      params: [{ name: "lvl", type: "string", title: "职级", default: "P6" }],
      aggregate: {
        source: "staff_snapshot",
        time: "at(clock)",
        where: "job_level = param(lvl)",
        measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
      },
    });
    const manual = compileHybridUnit({
      id: "param_manual",
      title: "参数聚合",
      primary_measure: "n",
      params: [{ name: "lvl", type: "string", title: "职级", default: "P6" }],
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "filtered", op: "filter", from: "base", where: "job_level = param(lvl)" },
        {
          id: "result",
          op: "aggregate",
          from: "filtered",
          by: ["group_by"],
          measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    });
    assert.equal(
      logicDigest(viaAggregate, registry, fx.catalog),
      logicDigest(manual, registry, fx.catalog),
    );
    const ran = await executeUnit({
      instance: fx.instance,
      ...env,
      unit: viaAggregate,
      params: { lvl: "P5" },
      group_by: ["org_name"],
      clock: NOV,
    });
    assert.ok(ran.ok, JSON.stringify(!ran.ok && ran.diagnostics));
    assert.ok(ran.result.rows.length > 0);
  });

  test("compileAggregateShorthand inherits params from prev -> parent -> [] and enforces 200-char title cap", async () => {
    const registry = buildRegistry();
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };
    const parent = registry.resolve("staff_by_level_param")!;

    // 1. Inherits parent's `level` parameter when compiling aggregate derived from parent.
    const inheritedFromParent = compileAggregateShorthand(
      {
        id: "p_child",
        version: "1",
        aggregate: {
          title: "派生高绩效指定职级人数",
          source: "staff_snapshot",
          time: "at(clock)",
          where: "job_level = param(level) AND perf_rating = 'A'",
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "高绩效人数" },
          },
          based_on: { unit_id: parent.id, version: parent.version },
        },
      },
      env,
    );
    assert.deepEqual(inheritedFromParent.unit.params, parent.params);

    // 2. When revising `prev`, `prev.params` takes precedence over `parent.params`.
    const prev = compileHybridUnit({
      id: "p_prev",
      title: "前版指标",
      primary_measure: "headcount",
      params: [{ name: "rating", type: "string", title: "绩效", default: "A" }],
      aggregate: {
        source: "staff_snapshot",
        time: "at(clock)",
        where: "perf_rating = param(rating)",
        measures: {
          headcount: { op: "count_distinct", column: "employee_id", title: "绩效人数" },
        },
      },
    });
    const inheritedFromPrev = compileAggregateShorthand(
      {
        id: "p_prev",
        version: "2",
        aggregate: {
          title: "前版优先修订",
          source: "staff_snapshot",
          time: "at(clock)",
          where: "perf_rating = param(rating) AND fte >= 0.5",
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "人数" },
          },
        },
      },
      { ...env, prev, parent },
    );
    assert.deepEqual(inheritedFromPrev.unit.params, prev.params);

    // 3. Title boundary: 200 chars passes, 201 chars fails for both object and JSON string.
    const baseBody = {
      source: "staff_snapshot",
      time: "at(clock)",
      measures: { n: { op: "count", title: "人数" } },
    };
    assert.ok(AggregateShorthandSchema.safeParse({ title: "字".repeat(200), ...baseBody }).success);
    assert.equal(
      AggregateShorthandSchema.safeParse({ title: "字".repeat(201), ...baseBody }).success,
      false,
    );
    const overStr = catchKernel(() =>
      compileAggregateShorthand(
        {
          id: "too_long",
          version: "1",
          aggregate: JSON.stringify({ title: "字".repeat(201), ...baseBody }),
        },
        env,
      ),
    );
    assert.equal(overStr.diagnostics[0]?.code, "SYNTAX_ERROR");
  });

  test("rejects conflicting, unknown or missing authoring sources and output on aggregate shorthand", () => {
    for (const bad of [
      { title: "缺来源" },
      {
        title: "steps+aggregate",
        steps: [{ id: "a", op: "scan", source: "staff_snapshot", time: "at(clock)" }],
        aggregate: {
          source: "staff_snapshot",
          time: "at(clock)",
          measures: { n: { op: "count" } },
        },
      },
      {
        title: "aggregate+output",
        aggregate: {
          source: "staff_snapshot",
          time: "at(clock)",
          measures: { n: { op: "count" } },
        },
        output: "result",
      },
      {
        title: "compose removed",
        compose: {
          inputs: { a: "staff_count", b: "ytd_leavers_count" },
          keep_groups: "a",
          measures: { r: "leaver_count / headcount" },
        },
      },
    ]) {
      const err = catchKernel(() => compileHybridUnit(bad));
      assert.equal(err.diagnostics[0]?.code, "SYNTAX_ERROR", JSON.stringify(bad));
    }
  });

  test("call expansion avoids colliding with caller steps named after synthetic callee steps", async () => {
    const callee = compileHybridUnit({
      id: "computed_callee",
      title: "计算型子指标",
      version: "1",
      status: "certified",
      space: "certified",
      steps: [
        { id: "base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: { n: { op: "count", title: "人数" } },
        },
        {
          id: "clean",
          op: "select",
          from: "agg",
          cols: ["group_by", { as: "doubled", expr: "n * 2", title: "双倍人数" }],
        },
      ],
    });
    const caller = compileHybridUnit({
      id: "caller_with_same_name",
      title: "同名步骤调用方",
      version: "1",
      status: "draft",
      steps: [
        { id: "a", op: "call", unit_id: "computed_callee", version: "1" },
        { id: "a__clean_derive", op: "select", from: "a", cols: ["doubled"] },
      ],
    });
    const registry = new UnitRegistry();
    registry.register(callee);
    registry.register(caller);
    const env = { catalog: fx.catalog, registry, viewer: VIEWERS.all, manifest: fx.manifest };

    const defCheck = checkDefinition({ ...env, unit: caller });
    assert.ok(defCheck.ok, JSON.stringify(defCheck.ok ? null : defCheck.diagnostics));

    for (const clock of [NOV, { kind: "latest" as const }]) {
      const direct = await executeUnit({ ...env, unit: callee, clock, instance: fx.instance });
      assert.ok(direct.ok, JSON.stringify(direct.ok ? null : direct.diagnostics));
      const expected = plain(direct.result.rows)[0]?.doubled;
      assert.equal(typeof expected, "number");
      const checked = typeCheckAnalysis({ ...env, unit: caller, clock });
      assert.ok(checked.ok, JSON.stringify(checked.ok ? null : checked.diagnostics));
      const exec = await executeUnit({ ...env, unit: caller, clock, instance: fx.instance });
      assert.ok(exec.ok, JSON.stringify(exec.ok ? null : exec.diagnostics));
      assert.equal(plain(exec.result.rows)[0]?.doubled, expected);
    }

    // Two-level nested collision: caller owns `a__mid__clean_derive`.
    const middle = compileHybridUnit({
      id: "middle_callee",
      title: "中间指标",
      version: "1",
      status: "certified",
      space: "certified",
      steps: [
        { id: "mid", op: "call", unit_id: "computed_callee", version: "1" },
        { id: "out", op: "select", from: "mid", cols: ["doubled"] },
      ],
    });
    const deepCaller = compileHybridUnit({
      id: "deep_caller",
      title: "深层同名调用方",
      version: "1",
      status: "draft",
      steps: [
        { id: "a", op: "call", unit_id: "middle_callee", version: "1" },
        { id: "a__mid__clean_derive", op: "select", from: "a", cols: ["doubled"] },
      ],
    });
    const deepRegistry = new UnitRegistry();
    deepRegistry.register(callee);
    deepRegistry.register(middle);
    deepRegistry.register(deepCaller);
    const deepExec = await executeUnit({
      catalog: fx.catalog,
      registry: deepRegistry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
      unit: deepCaller,
      clock: { kind: "latest" },
      instance: fx.instance,
    });
    const latestDirect = await executeUnit({
      ...env,
      unit: callee,
      clock: { kind: "latest" },
      instance: fx.instance,
    });
    assert.ok(latestDirect.ok, JSON.stringify(latestDirect.ok ? null : latestDirect.diagnostics));
    assert.ok(deepExec.ok, JSON.stringify(deepExec.ok ? null : deepExec.diagnostics));
    assert.equal(
      plain(deepExec.result.rows)[0]?.doubled,
      plain(latestDirect.result.rows)[0]?.doubled,
    );
  });
});
