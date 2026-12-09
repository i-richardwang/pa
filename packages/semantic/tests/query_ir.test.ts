import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleSemanticPackage, validateQueryFeasibility } from "../src/index.ts";
import { count, dataset, files, measure } from "./package_fixture.ts";

const catalog = assembleSemanticPackage({
  ...files,
  metrics: [
    count,
    {
      ...count,
      id: "monthly",
      time_contract: {
        ...count.time_contract,
        time_constraints: { grain: "month", comparison: "explicit_only" },
      },
    },
    {
      ...count,
      id: "annual",
      time_contract: { ...count.time_contract, window: "ytd" },
      incompatible_dimensions: [{ dimension: "city", reason: "累计人数不支持按城市拆分" }],
    },
    {
      ...measure,
      id: "derived",
      time_contract: { aggregation: "recompute", window: "ytd" },
      formula: { metric: "annual" },
    },
  ],
});
const metric = (id = "count") => ({ kind: "metric", metric: id, key: "value" });
function problems(overrides: object) {
  return validateQueryFeasibility(
    catalog,
    {
      time: { kind: "latest_month" },
      columns: [metric()],
      ...overrides,
    },
    { as_of_month: "2025-01" },
  );
}

test("each primary and comparison bucket of a year-scoped measure stays in one calendar year", () => {
  const columns = [metric("annual")];
  const trailing = { kind: "trailing", unit: "month", count: 2, grain: "total" };
  const expected = [
    {
      code: "year_required",
      field: "columns.0",
      message: "所选汇总期间跨越自然年。",
      suggestion: "请按年分桶或选择同一自然年。",
    },
  ];
  assert.deepEqual(problems({ columns, time: trailing }), expected);
  assert.deepEqual(problems({ columns, time: { ...trailing, grain: "year" } }), []);
  assert.deepEqual(
    problems({
      columns,
      time: {
        kind: "month",
        month: "2025-01",
        compare: { kind: "custom", from: "2023-12", to: "2024-01" },
      },
    }),
    expected,
  );
});

test("monthly measures validate the whole custom baseline and require explicit comparisons", () => {
  const columns = [metric("monthly")];
  const time = { kind: "month", month: "2025-01" };
  const compare = { kind: "custom", from: "2024-01", to: "2024-02" };
  assert.deepEqual(problems({ columns, time: { ...time, compare } }), [
    {
      code: "month_required",
      field: "columns.0",
      message: "人数要求按月查询",
      suggestion: "请选择单月或按月分桶。",
    },
  ]);
  assert.deepEqual(
    problems({ columns, time: { ...time, compare: { ...compare, to: compare.from } } }),
    [],
  );
  assert.equal(
    problems({ columns, time: { ...time, compare: "previous_year" } })[0].code,
    "explicit_comparison_required",
  );
});

test("share denominators respect completed hierarchies and column field names", () => {
  const share = {
    kind: "percent_of_total",
    key: "share",
    metric: "count",
    over_dimension: "region",
  };
  assert.deepEqual(problems({ columns: [share], dimensions: ["region", "city"] }), [
    {
      code: "percent_of_total_hierarchy_conflict",
      field: "columns.0",
      message: "按「区域」计算占比时不能保留下级分组。",
      suggestion: "请改用最细分组维度计算占比，或移除下级维度。",
    },
  ]);
  assert.deepEqual(
    problems({ columns: [{ ...share, over_dimension: "city" }], dimensions: ["city"] }),
    [],
  );
  for (const key of ["bucket_idx", "region"]) {
    assert.equal(
      problems({ columns: [{ ...metric(), key }], dimensions: ["city"] })[0].code,
      "field_collision",
    );
  }
});

test("bucket budget includes the baseline and reports a localized diagnostic", () => {
  const time = {
    kind: "range",
    grain: "month",
    from: "2020-01",
    to: "2024-12",
    compare: "previous_year",
  };
  assert.deepEqual(problems({ time }), []);
  assert.deepEqual(problems({ time: { ...time, to: "2025-01" } }), [
    {
      code: "invalid_period",
      field: "time",
      message: "时间范围超出可查询的期间数或年份范围",
      suggestion: "请缩短范围或使用更粗的时间粒度。",
    },
  ]);
});

test("calendar measures reject observation selectors and inherit incompatible dimension rules", () => {
  assert.deepEqual(problems({ time: { kind: "observation", selection: { kind: "latest" } } }), [
    {
      code: "observation_unavailable",
      field: "columns.0",
      message: "人数使用日历时间",
      suggestion: "请选择日历期间。",
    },
  ]);
  assert.deepEqual(problems({ columns: [metric("derived")], dimensions: ["city"] }), [
    {
      code: "incompatible_dimension",
      field: "columns.0",
      message: "累计人数不支持按城市拆分",
      suggestion: "请移除城市或改选指标。",
    },
  ]);
});

test("period diagnostics identify the fixed column whose trailing range exceeds supported years", () => {
  const time = { kind: "trailing", unit: "year", count: 9999, grain: "total" };
  const [issue] = problems({ columns: [metric(), { ...metric(), key: "fixed", time }] });
  assert.equal(issue.code, "invalid_period");
  assert.equal(issue.field, "columns.1.time");
});

test("global and column filters enforce member visibility, scalar types and declared numeric operators", () => {
  for (const [op, value] of [
    ["gt", 1],
    ["gte", 1],
    ["lt", 2],
    ["lte", 2],
    ["between", [1, 2]],
    ["one_of", [1]],
    ["none_of", [2]],
  ]) {
    assert.deepEqual(problems({ filters: [{ dimension: "grade", op, value }] }), []);
  }
  for (const op of ["one_of", "none_of"]) {
    assert.deepEqual(
      problems({ columns: [{ ...metric(), filters: [{ dimension: "region", op, value: [1] }] }] }),
      [
        {
          code: "filter_type",
          field: "columns.0.filters",
          message: "区域的筛选值类型有误",
          suggestion: "请按维度类型填写筛选值。",
        },
      ],
    );
  }
  assert.equal(
    problems({ filters: [{ dimension: "city", op: "gte", value: 1 }] })[0].code,
    "numeric_filter_unavailable",
  );
  assert.equal(
    problems({ filters: [{ dimension: "employee_id", op: "one_of", value: ["abc"] }] })[0].code,
    "unknown_dimension",
  );
  for (const [op, value] of [
    ["between", [2, 1]],
    ["one_of", []],
    ["equals", 2],
  ]) {
    const [issue] = problems({ filters: [{ dimension: "grade", op, value }] });
    assert.equal(issue.code, "invalid_query");
    assert.match(issue.field, /^filters\.0/);
    assert.match(issue.message, /[\u4e00-\u9fff]/);
  }
  assert.match(
    problems({ filters: [{ dimension: "grade", op: "between", value: [2, 1] }] })[0].message,
    /数值区间下界不能大于上界/,
  );
});

test("column calculations and HAVING accept only applicable operands", () => {
  const calc = {
    kind: "calc",
    key: "rate",
    title: "比率",
    expr: { op: "/", left: "value", right: { literal: 2 } },
  };
  const columns = [metric(), calc];
  assert.deepEqual(
    problems({
      columns,
      having: [
        { column: "rate", op: "ne", value: 0 },
        { column: "rate", op: "is_not_null" },
        { column: "value", op: "is_null" },
      ],
    }),
    [],
  );
  for (const having of [
    [{ column: "rate", op: "is_null", value: 2 }],
    [{ column: "rate", op: "ne" }],
    [{ column: "rate", op: "ne", value: Infinity }],
  ])
    assert.equal(problems({ columns, having })[0].code, "invalid_query");
  assert.deepEqual(
    problems({ columns: [{ ...calc, expr: { ...calc.expr, left: { literal: 1 } } }] }),
    [
      {
        code: "invalid_query",
        field: "columns.0.expr",
        message: "计算列至少引用一个结果列",
        suggestion: "请按字段声明填写有效值。",
      },
    ],
  );
  assert.equal(
    problems({ columns: [metric(), { ...calc, expr: { ...calc.expr, left: "missing" } }] })[0].code,
    "unknown_column",
  );
});

test("sort resolves its dimension, column and ranking level against the effective grouping", () => {
  const grouped = { dimensions: ["city"] };
  const sorted = (sort: object) =>
    problems({ ...grouped, sort }).map((problem) => [problem.code, problem.field]);
  assert.deepEqual(
    sorted({ kind: "dimension", dimension: "region", direction: "asc", limit: { count: 2 } }),
    [],
  );
  assert.deepEqual(
    sorted({
      kind: "column",
      column: "value",
      direction: "asc",
      limit: { count: 2, level: "region" },
    }),
    [],
  );
  assert.deepEqual(sorted({ kind: "dimension", dimension: "grade", direction: "asc" }), [
    ["invalid_sort", "sort.dimension"],
  ]);
  assert.deepEqual(sorted({ kind: "column", column: "missing", direction: "asc" }), [
    ["invalid_sort", "sort.column"],
  ]);
  assert.deepEqual(
    sorted({
      kind: "column",
      column: "value",
      direction: "asc",
      limit: { count: 2, level: "grade" },
    }),
    [["invalid_sort", "sort.limit.level"]],
  );
  for (const sort of [
    { by: "value", direction: "asc" },
    { kind: "dimension", direction: "asc" },
    { kind: "dimension", dimension: "city", direction: "asc", limit: { count: 2, level: "city" } },
    { kind: "column", column: "value", direction: "asc", level: "region" },
    { kind: "column", column: "value", direction: "asc", limit: { level: "region" } },
  ]) {
    const [code, field] = sorted(sort)[0];
    assert.equal(code, "invalid_query");
    assert.match(field, /^sort\b/);
  }
});

test("a result column key may be dimension", () => {
  assert.deepEqual(
    problems({
      dimensions: ["city"],
      columns: [{ ...metric(), key: "dimension" }],
      sort: { kind: "column", column: "dimension", direction: "desc", limit: { count: 1 } },
    }),
    [],
  );
});

test("share-of-total rejects overlapping dimension categories", () => {
  const dimensions = dataset.dimensions.map((d) =>
    d.id === "city" ? { ...d, dimension_kind: "overlapping" } : d,
  );
  const overlapping = assembleSemanticPackage({ ...files, datasets: [{ ...dataset, dimensions }] });
  const issues = validateQueryFeasibility(overlapping, {
    time: { kind: "latest_month" },
    dimensions: ["city"],
    columns: [{ kind: "percent_of_total", key: "share", metric: "count", over_dimension: "city" }],
  });
  assert.deepEqual(
    issues.map((i) => i.code),
    ["query_calculation_overlapping_dimension"],
  );
});

test("column Top-N keeps every transitive share denominator in its ranking level", () => {
  const input = {
    dimensions: ["city"],
    columns: [
      { kind: "percent_of_total", key: "share", metric: "count", over_dimension: "city" },
      {
        kind: "calc",
        key: "nested",
        title: "Nested",
        expr: { op: "*", left: "share", right: { literal: 2 } },
      },
      {
        kind: "calc",
        key: "measure",
        title: "Measure",
        expr: { op: "+", left: "nested", right: { literal: 1 } },
      },
    ],
  };
  for (const column of ["share", "measure"]) {
    const ranked = (limit: object) =>
      problems({ ...input, sort: { kind: "column", column, direction: "desc", limit } });
    assert.deepEqual(
      ranked({ count: 3, level: "region" }).map((problem) => problem.field),
      ["sort.limit.level"],
    );
    assert.deepEqual(ranked({ count: 3, level: "city" }), []);
    assert.deepEqual(ranked({ count: 3 }), []);
  }
});
