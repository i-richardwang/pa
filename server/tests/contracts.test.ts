import { strict as assert } from "node:assert";
import { test } from "node:test";
import { APIError } from "better-auth";
import { describeError } from "../src/core/contracts.ts";
import {
  assembleSemanticPackage,
  assignChannels,
  datasetSchema,
  expandTimeBuckets,
  metricSchema,
  nextMonth,
  referencedColumns,
  resolveTimeSpec,
  formatRoundedNumber,
  semanticQuery,
  validateQueryFeasibility,
} from "@pa/semantic";
import { loadSemanticPackage } from "../src/engine/package_loader.ts";
const catalog = await loadSemanticPackage("demo");
function assemble(
  metrics: unknown[],
  datasets: unknown[] = [...catalog.datasets.values()].map(({ extends: _, ...d }) => d),
) {
  return assembleSemanticPackage({
    manifest: catalog.manifest,
    policies: catalog.policies,
    datasets,
    metrics,
  });
}
test("auth errors describe account, key and consent failures in Chinese", () => {
  assert.deepEqual(
    describeError(
      new APIError("BAD_REQUEST", {
        code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
        message: "User already exists",
      }),
    ),
    {
      status: 409,
      error: { code: "CONFLICT", message: "该邮箱已被注册，请改用其他邮箱" },
    },
  );
  for (const [code, message] of [
    ["PASSWORD_TOO_SHORT", "密码过短，请增加密码长度"],
    ["INVALID_NAME_LENGTH", "API 密钥名称长度不符合要求"],
    ["UNKNOWN_REASON", "认证请求参数无效"],
  ]) {
    assert.deepEqual(
      describeError(new APIError("BAD_REQUEST", { code, message: "Invalid request" })),
      {
        status: 400,
        error: { code: "VALIDATION_ERROR", message },
      },
    );
  }
  assert.equal(
    describeError(new APIError("UNAUTHORIZED", { error: "invalid_signature" })).error.message,
    "授权请求签名无效或已过期，请从客户端重新连接",
  );
  assert.equal(
    describeError(new APIError("FORBIDDEN", { message: "Permission denied" })).error.message,
    "当前账号无权执行此操作",
  );
});

test("assembly rejects unresolved, cyclic, incompatible and duplicate definitions", () => {
  const metrics = [...catalog.metrics.values()];
  const m = catalog.metrics.get("headcount_variance")!;
  assert.ok("formula" in m);
  assert.throws(() => assemble([...metrics, m]), /Duplicate metric/);
  for (const [metric, pattern] of [
    ["unknown", "unknown reference"],
    ["headcount_variance", "cycle"],
    ["separation_count", "time basis"],
  ] as const) {
    assert.throws(
      () => assemble(metrics.map((v) => (v === m ? { ...m, formula: { metric } } : v))),
      new RegExp(pattern),
    );
  }
  assert.throws(
    () => assemble(metrics.filter((v) => v.id !== "q12_respondent_count")),
    /unknown reference/,
  );
  const datasets = [...catalog.datasets.values()].map(({ extends: _, ...d }) => d);
  assert.throws(
    () =>
      assemble(
        metrics,
        datasets.filter((d) => d.id !== "employee_snapshot"),
      ),
    /unknown reference/,
  );
  assert.throws(
    () =>
      assemble(
        metrics,
        datasets.map((d, i) =>
          i
            ? d
            : {
                ...d,
                dimensions: d.dimensions.map((v) =>
                  v.id === "organization_name" ? { ...v, title: "Other title" } : v,
                ),
              },
        ),
      ),
    /Conflicting dimension/,
  );
});
test("leaf predicates belong to the aggregation and windows belong to the time contract", () => {
  const leaf = catalog.metrics.get("separation_count")!;
  assert.ok("agg" in leaf);
  const where = { column: "leave_type", op: "one_of", value: ["主动离职"] };
  assert.ok(metricSchema.safeParse({ ...leaf, agg: { ...leaf.agg, where } }).success);
  assert.equal(metricSchema.safeParse({ ...leaf, where }).success, false);
  assert.equal(
    metricSchema.safeParse({ ...leaf, window: leaf.time_contract.window }).success,
    false,
  );
});
test("calendar and observation periods resolve independently", () => {
  assert.equal(nextMonth("2024-12"), "2025-01");
  const ctx = {
    as_of_month: "2025-02",
    occurrences: [
      { id: "spring", date: "2024-05-15" },
      { id: "winter", date: "2024-12-01" },
    ],
  };
  assert.deepEqual(expandTimeBuckets({ from: "2024-11", to: "2025-02" }, "quarter"), [
    { from: "2024-11", to: "2024-12" },
    { from: "2025-01", to: "2025-02" },
  ]);
  const ytd = resolveTimeSpec({ kind: "ytd", grain: "total", compare: "previous_year" }, ctx);
  assert.deepEqual(ytd.comparison, [{ from: "2024-01", to: "2024-02" }]);
  const prev = resolveTimeSpec(
    { kind: "quarter", year: 2025, quarter: 1, compare: "previous_period" },
    ctx,
  );
  assert.deepEqual(prev.comparison, [{ from: "2024-10", to: "2024-12" }]);
  const obs = resolveTimeSpec(
    { kind: "observation", selection: { kind: "as_of", date: "2024-08-01" } },
    ctx,
  );
  assert.deepEqual(obs.occurrences, [ctx.occurrences[0]]);
  assert.throws(() =>
    resolveTimeSpec({ kind: "observation", selection: { kind: "occurrence", id: "unknown" } }, ctx),
  );
  assert.equal(formatRoundedNumber(1.005, "decimal", 2), "1.01");
  assert.equal(formatRoundedNumber(-1.25, "decimal", 1), "-1.3");
  assert.equal(formatRoundedNumber(-0.001, "decimal", 2), "0.00");
});
test("discrete observation selections follow the latest published waves and preserve date ties", () => {
  const occurrences = [
      { id: "a", date: "2025-01-01" },
      { id: "b", date: "2025-06-01" },
      { id: "c", date: "2025-06-01" },
    ],
    ctx = { as_of_month: "2025-06", occurrences };
  const latest = resolveTimeSpec(
    { kind: "observation", selection: { kind: "last_n", count: 1 } },
    ctx,
  );
  assert.deepEqual(latest.kind === "observation" && latest.occurrences, [occurrences[2]]);
  const subset = resolveTimeSpec(
    { kind: "observation", selection: { kind: "occurrences", ids: ["c", "a"] } },
    ctx,
  );
  assert.deepEqual(subset.kind === "observation" && subset.occurrences, [
    occurrences[0],
    occurrences[2],
  ]);
});
test("editor and compiler receive diagnostics for unsupported combinations", () => {
  const query = {
    time: { kind: "latest_month" },
    dimensions: ["organization_name"],
    columns: [{ key: "n", kind: "metric", metric: "active_headcount" }],
  };
  assert.deepEqual(validateQueryFeasibility(catalog, query), []);
  const codes = (overrides: object) =>
    validateQueryFeasibility(catalog, { ...query, ...overrides }).map((i) => i.code);
  assert.ok(codes({ dimensions: ["employee_name"] }).includes("unknown_dimension"));
  assert.ok(
    codes({
      dimensions: ["job_family_name"],
      columns: [{ key: "n", kind: "metric", metric: "headcount_variance" }],
    }).includes("incompatible_dimension"),
  );
  assert.ok(
    codes({
      time: { kind: "year", year: 2025, grain: "total" },
      columns: [{ key: "n", kind: "metric", metric: "monthly_hire_rate" }],
    }).includes("month_required"),
  );
  assert.ok(
    codes({
      columns: [{ kind: "calc", key: "n", title: "X", expr: { op: "+", left: "n", right: "x" } }],
    }).includes("column_cycle"),
  );
  assert.ok(codes({ columns: [] }).includes("invalid_query"));
  assert.deepEqual(
    assignChannels("pie", {
      timeShape: "single",
      dimensions: ["region"],
      measures: ["sales"],
      additive: { sales: true },
    }),
    {
      x: "region",
      y: ["sales"],
    },
  );
});

test("time axes cannot mix survey waves and calendar metrics in the same formula", () => {
  const base = catalog.metrics.get("headcount_variance")!;
  const mixed = {
    ...base,
    id: "mixed",
    formula: {
      op: "add",
      left: { metric: "active_headcount" },
      right: { metric: "q12_respondent_count" },
    },
  };
  assert.throws(() => assemble([...catalog.metrics.values(), mixed]), /time axes/);
});
test("rolling formulas, nested arithmetic and availability guards retain distinct input roles", () => {
  const base = catalog.metrics.get("rolling_12m_separation_rate")!;
  const guarded = {
    ...base,
    id: "guarded",
    formula: {
      op: "availability_guard",
      value: { metric: base.id },
      availability: { metric: "active_headcount" },
    },
  };
  const nested = {
    ...base,
    id: "nested",
    formula: { op: "mul", left: guarded.formula, right: { metric: base.id } },
  };
  const flowOverStock = {
    id: "monthly_leave_over_headcount",
    title: "Monthly leave over headcount",
    description: "Monthly separation flow over month-end active headcount.",
    domain: "workforce_movement",
    format: "percent",
    time_contract: {
      aggregation: "recompute",
      window: "selected",
      time_constraints: { grain: "month" },
    },
    formula: {
      op: "ratio",
      left: { metric: "separation_count", missing: "zero" },
      right: { metric: "active_headcount", missing: "null" },
    },
  };
  const all = assemble([...catalog.metrics.values(), guarded, nested, flowOverStock]);
  assert.equal(all.valueBases.get("nested"), "rolling");
  assert.equal(all.valueBases.get("monthly_leave_over_headcount"), "whole_bucket");
});

test("package assembly isolates protected record columns and guarded value dependencies", () => {
  const metrics = [...catalog.metrics.values()];
  const base = metrics.find((m) => m.id === "q12_responded_count")!;
  assert.throws(
    () => assemble(metrics.map((m) => (m === base ? { ...m, guards: [] } : m))),
    /minimum_support/,
  );
  const ds = [...catalog.datasets.values()].map(({ extends: _, ...d }) => d);
  const d = ds.find((d) => d.record_set)!;
  const protectedColumn = d.dimensions.find((dim) => dim.id === d.record_set!.record_key)!.column;
  const publicDim = d.dimensions.find((dim) => !dim.internal)!;
  for (const transform of [undefined, { op: "substr", start: 1, length: 1 }]) {
    const alias = { ...publicDim, id: "identity_alias", column: protectedColumn, transform };
    assert.throws(
      () =>
        assemble(
          metrics,
          ds.map((v) => (v === d ? { ...d, dimensions: [...d.dimensions, alias] } : v)),
        ),
      /record column/,
    );
  }
  for (const op of ["count_distinct", "avg", "min", "max"]) {
    assert.throws(
      () =>
        assemble([
          ...metrics,
          {
            ...base,
            id: "invalid_average",
            agg: { op: "period_average", value: { op, column: "score" } },
          },
        ]),
      /无效输入|无效选项/,
    );
  }
});
test("calendar expansion rejects oversized axes at resolution", () => {
  assert.equal(expandTimeBuckets({ from: "2020-01", to: "2029-12" }, "month").length, 120);
  assert.throws(
    () =>
      resolveTimeSpec(
        { kind: "range", from: "2020-01", to: "2030-01", grain: "month" },
        { as_of_month: "2030-01" },
      ),
    /120 个/,
  );
});

test("query cardinality limits apply to shared and column-local predicates", () => {
  const column = { kind: "metric", key: "count", metric: "active_headcount" };
  const query = { time: { kind: "latest_month" }, columns: [column] };
  const filter = { dimension: "org", op: "one_of", value: ["one"] };
  const cases: [number, (n: number) => object][] = [
    [12, (n) => ({ dimensions: Array(n).fill("org") })],
    [30, (n) => ({ columns: Array(n).fill(column) })],
    [30, (n) => ({ filters: Array(n).fill(filter) })],
    [30, (n) => ({ columns: [{ ...column, filters: Array(n).fill(filter) }] })],
    [20, (n) => ({ having: Array(n).fill({ column: "count", op: "gt", value: 1 }) })],
    ...(["one_of", "none_of"] as const).map(
      (op) =>
        [500, (n: number) => ({ filters: [{ ...filter, op, value: Array(n).fill("unit") }] })] as [
          number,
          (n: number) => object,
        ],
    ),
  ];
  for (const [max, fields] of cases) {
    assert.ok(semanticQuery.safeParse({ ...query, ...fields(max) }).success);
    assert.ok(!semanticQuery.safeParse({ ...query, ...fields(max + 1) }).success);
  }
});

test("cutoff snapshots require calendar last + ytd, while monthly stocks use selected", () => {
  const datasets = [...catalog.datasets.values()].map(({ extends: _, ...d }) => d);
  const base = datasets.find((d) => d.id === "employee_snapshot")!;
  const snapshot = { ...base, id: "cohort", period_mode: "ytd_snapshot", record_set: undefined };
  const stock = catalog.metrics.get("active_headcount")!;
  assert.ok("agg" in stock);
  const contract = { aggregation: "last", window: "ytd", value_basis: "ytd" };
  const leaf = {
    ...stock,
    id: "cohort_size",
    dataset: snapshot.id,
    drilldown: undefined,
    time_contract: contract,
  };
  const formula = {
    op: "availability_guard",
    value: { metric: leaf.id },
    availability: { metric: stock.id },
  };
  const guard = {
    ...catalog.metrics.get("headcount_variance")!,
    domain: stock.domain,
    id: "guard",
    formula,
    time_contract: contract,
    drilldown: undefined,
  };
  const check = (metrics: unknown[], dataset: unknown = snapshot) =>
    assemble([stock, ...metrics], [...datasets, dataset]);
  assert.equal(check([leaf, guard]).valueBases.get(guard.id), "ytd");
  assert.throws(
    () => check([leaf, { ...guard, formula: { ...formula, value: { metric: stock.id } } }]),
    /time window/,
  );
  for (const mode of [undefined, "monthly"]) {
    for (const window of ["ytd", { rolling_months: 3 }])
      assert.throws(
        () =>
          check([{ ...leaf, time_contract: { aggregation: "last", window } }], {
            ...snapshot,
            period_mode: mode,
          }),
        /Monthly last/,
      );
  }
  for (const [aggregation, window] of [
    ["sum", "ytd"],
    ["average", "ytd"],
    ["last", "selected"],
    ["last", { rolling_months: 3 }],
  ])
    assert.throws(
      () => check([{ ...leaf, time_contract: { aggregation, window } }]),
      /YTD snapshot/,
    );
  assert.throws(
    () => check([{ ...leaf, agg: { op: "period_average", value: { op: "count" } } }]),
    /YTD snapshot/,
  );
  assert.throws(() => check([leaf], { ...snapshot, time_source: "survey" }), /calendar source/);
  const numerator = { ...stock, id: "flow", time_contract: { aggregation: "sum", window: "ytd" } };
  for (const denominator of [stock, leaf]) {
    const ratio = {
      ...guard,
      time_contract: { aggregation: "recompute", window: "ytd" },
      formula: { op: "ratio", left: { metric: numerator.id }, right: { metric: denominator.id } },
    };
    assert.equal(check([leaf, numerator, ratio]).valueBases.get(ratio.id), "ytd");
  }
});

test("label paths are physical columns only on datasets with a department path", () => {
  const tree = catalog.manifest.org_scope.department_tree!;
  const c = assembleSemanticPackage({
    manifest: {
      ...catalog.manifest,
      org_scope: {
        ...catalog.manifest.org_scope,
        department_tree: { ...tree, label_path_column: "label_path" },
      },
    },
    policies: {
      ...catalog.policies,
      row_level: {
        ...catalog.policies.row_level,
        datasets: {
          employee_snapshot: { org_scope: "organization_name", department_path_column: null },
        },
      },
    },
    datasets: [...catalog.datasets.values()].map(({ extends: _, ...d }) => d),
    metrics: [...catalog.metrics.values()],
  });
  assert.ok(referencedColumns(c, c.datasets.get("headcount_plan")!).has("label_path"));
  assert.ok(!referencedColumns(c, c.datasets.get("employee_snapshot")!).has("label_path"));
});

test("datasets default to monthly storage and department trees declare their bindings", () => {
  const source = catalog.datasets.get("employee_snapshot")!;
  const hierarchies = [{ id: "departments", levels: ["organization_name", "department_id"] }];
  const dataset = datasetSchema.parse({ ...source, period_mode: undefined, hierarchies });
  assert.equal(dataset.period_mode, "monthly");
  assert.deepEqual(dataset.hierarchies, hierarchies);
  assert.deepEqual(catalog.manifest.org_scope.department_tree, {
    id_dimension: "department_id",
    label_dimension: "department_name",
    path_column: "department_id_path",
  });
});

test("organization scope and row-level bindings use public dimensions and non-record columns", () => {
  const source = catalog.datasets.get("employee_snapshot")!;
  const datasets = [...catalog.datasets.values()].map(({ extends: _, ...d }) => d);
  const orgScope = catalog.manifest.org_scope;
  const tree = orgScope.department_tree!;
  const assembleScope = ({
    primary = orgScope.primary.dimension,
    departmentTree = tree,
    mapping = catalog.policies.row_level.default_mapping,
    dimensions = source.dimensions,
  } = {}) =>
    assembleSemanticPackage({
      manifest: {
        ...catalog.manifest,
        org_scope: {
          ...orgScope,
          primary: { ...orgScope.primary, dimension: primary },
          department_tree: departmentTree,
        },
      },
      policies: {
        ...catalog.policies,
        row_level: {
          ...catalog.policies.row_level,
          datasets: { employee_snapshot: mapping },
        },
      },
      datasets: datasets.map((d) => (d.id === source.id ? { ...d, dimensions } : d)),
      metrics: [...catalog.metrics.values()],
    });
  const internal = /Organization scope references internal dimension/;
  const protectedColumn = /Organization scope references record column/;
  assert.throws(() => assembleScope({ primary: "employee_name" }), internal);
  assert.throws(() => assembleScope({ mapping: { org_scope: "employee_name" } }), internal);
  assert.throws(
    () => assembleScope({ departmentTree: { ...tree, id_dimension: "employee_id" } }),
    internal,
  );
  assert.throws(
    () => assembleScope({ departmentTree: { ...tree, label_dimension: "employee_name" } }),
    internal,
  );
  assert.throws(
    () => assembleScope({ departmentTree: { ...tree, path_column: "record_key" } }),
    protectedColumn,
  );
  assert.throws(
    () => assembleScope({ departmentTree: { ...tree, label_path_column: "employee_name" } }),
    protectedColumn,
  );
  assert.throws(
    () =>
      assembleScope({
        mapping: { org_scope: "organization_name", department_path_column: "employee_id" },
      }),
    protectedColumn,
  );
  assert.throws(
    () =>
      assembleScope({
        dimensions: source.dimensions.map((dim) =>
          dim.id === "organization_name" ? { ...dim, column: "employee_name" } : dim,
        ),
      }),
    protectedColumn,
  );
});
