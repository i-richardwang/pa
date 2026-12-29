import assert from "node:assert/strict";
import { afterAll, test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  attributeDimension,
  type AttributionSide,
  attributionTotal,
  decompose,
  attributionPlan,
  RATIO_PARTS,
  withRatioParts,
} from "../src/engine/attribution.ts";
import { defineCatalog, type SourceSpec } from "../src/engine/catalog.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import type { AnalysisUnit } from "../src/engine/ir.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import {
  type AttributionDimension,
  type AttributionPayload,
  AttributionPayloadSchema,
  AttributionFindingsSchema,
  canExploreAttribution,
  explainableMeasures,
  isSameSign,
  PROTECTED_REASON,
  pinnedDimensions,
} from "../src/protocol/attribution.ts";
import { attributionInsight } from "../src/protocol/attribution_table.ts";
import type { CrystalBoxPayload } from "../src/protocol/card.ts";
import type { Scalar } from "../src/protocol/types.ts";
import { plain, VIEWERS } from "./fixture.ts";

const instance = await DuckDBInstance.create(":memory:");
afterAll(() => instance.closeSync());
const conn = await instance.connect();
try {
  // Region is missing for some people on both sides, and `tiny` holds two people.
  await conn.run(`
    CREATE TABLE staff AS SELECT 'p' || i AS person, 'O' || (i % 2) AS org,
        CASE WHEN i < 10 THEN 'north' WHEN i < 16 THEN 'south' ELSE NULL END AS region,
        CASE WHEN i < 2 THEN 'tiny' WHEN i < 12 THEN 'mid' ELSE 'big' END AS band,
        (i % 3 = 0)::INTEGER AS engaged, 1.0 AS fte, CASE WHEN i%3<>0 THEN 20+i END AS age, dt
      FROM range(20) r(i) CROSS JOIN (VALUES (DATE '2025-11-01'), (DATE '2026-11-01')) t(dt);
    CREATE TABLE exits AS SELECT 'p' || i AS person, 'O' || (i % 2) AS org,
        CASE WHEN i < 10 THEN 'north' WHEN i < 16 THEN 'south' ELSE NULL END AS region, dt
      FROM (VALUES (1), (11), (12), (17), (18), (19)) t(i) CROSS JOIN (SELECT DATE '2026-11-01' AS dt);`);
} finally {
  conn.closeSync();
}

const text = (title: string) => ({ scalar: "string" as const, title });
const source = (id: string, role: SourceSpec["role"], extra: Partial<SourceSpec> = {}) => ({
  id,
  title: id,
  table_ref: id,
  role,
  entity: "person",
  privacy_tier: "governed_business" as const,
  time_column: "dt",
  time_grain: "month" as const,
  org_scope: { org_column: "org", context_label: "所属组织" },
  ...extra,
  columns: {
    dt: { scalar: "date" as const, title: "日期" },
    org: text("组织"),
    person: {
      ...text("成员"),
      identity: { entity: "person", class: "entity_key" as const, person_entity: true },
    },
    region: text("区域"),
    ...extra.columns,
  },
});
const staffColumns = {
  band: text("职级"),
  age: { scalar: "number" as const, title: "年龄", quantity: "attribute" as const },
  engaged: { scalar: "number" as const, title: "敬业", quantity: "attribute" as const },
  fte: { scalar: "number" as const, title: "FTE", quantity: "stock" as const },
};
const catalogAt = (k_anonymity: number) =>
  defineCatalog({
    sources: {
      staff: source("staff", "entity_state", { k_anonymity, columns: staffColumns }),
      exits: source("exits", "entity_event", { k_anonymity }),
    },
  });
const catalog = catalogAt(0);

const recipe = (id: string, steps: object[], output: string): AnalysisUnit =>
  compileHybridUnit({
    id,
    title: id,
    version: "1",
    status: "draft",
    space: "personal",

    steps,
    output,
  });
const headcount = [
  { id: "people", op: "scan", source: "staff", time: "at(clock)" },
  {
    id: "hc",
    op: "aggregate",
    from: "people",
    by: ["group_by"],
    measures: { headcount: { op: "count_distinct", column: "person", title: "人数" } },
  },
];
const exitSteps = [
  { id: "gone", op: "scan", source: "exits", time: "at(clock)" },
  {
    id: "ex",
    op: "aggregate",
    from: "gone",
    by: ["group_by"],
    measures: { leavers: { op: "count_distinct", column: "person", title: "离职" } },
  },
];
const turnover = (op: string) =>
  recipe(
    `turnover_${op}`,
    [
      ...headcount,
      ...exitSteps,
      { id: "both", op, left: "hc", right: "ex", on: ["group_by"], org_attribution: "left" },
      {
        id: "rated",
        op: "derive",
        from: "both",
        cols: { rate: { expr: "coalesce(leavers, 0) / headcount", title: "离职率" } },
      },
      { id: "clean", op: "select", from: "rated", cols: ["group_by", "rate as turnover"] },
    ],
    "clean",
  );
const engagement = recipe(
  "engagement",
  [
    headcount[0]!,
    {
      id: "scored",
      op: "aggregate",
      from: "people",
      by: ["group_by"],
      measures: {
        engaged_rate: {
          op: "safe_ratio",
          title: "敬业率",
          numerator: { op: "count_distinct", column: "person", where: "engaged = 1" },
          denominator: { op: "count_distinct", column: "person" },
        },
      },
    },
  ],
  "scored",
);

async function run(
  unit: AnalysisUnit,
  group_by: string[] | undefined,
  { at = "2026-11", using = catalog } = {},
) {
  const executed = await executeUnit({
    unit,
    catalog: using,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    instance,
    manifest: {
      vintage: "v1",
      published_at: "2026-12-01T00:00:00Z",
      watermarks: { staff: "2026-11", exits: "2026-11" },
    },
    clock: { kind: "point", at },
    group_by,
    require_aggregated: true,
  });
  assert.ok(executed.ok, JSON.stringify(executed));
  const { rows, meta, checked } = executed.result;
  return {
    rows,
    suppressed_cell_count: meta.suppressed_cell_count,
    suppression: checked.suppression,
    checked,
  };
}

async function explained(
  unit: AnalysisUnit,
  measure: string,
  key: string,
  { using = catalog, against }: { using?: typeof catalog; against?: string } = {},
): Promise<AttributionDimension> {
  const family = attributionPlan((await run(unit, [], { using })).checked, measure);
  assert.ok(family.kind !== "unsupported");
  const ratio = family.kind === "weighted_ratio" ? family : undefined;
  const target = ratio ? withRatioParts(ratio, (x) => x) : unit;
  const columns = { measure, ...(ratio && RATIO_PARTS) };
  const side = async (at: string) => {
    const total = attributionTotal(await run(target, [], { at, using }), columns);
    assert.ok(total);
    return { total, run: await run(target, [key], { at, using }), columns };
  };
  return attributeDimension({
    dimension: { key, title: key },
    family,
    current: await side("2026-11"),
    ...(against && { reference: await side(against) }),
  });
}

const contributions = (d: { slices: { contribution: number }[] }) =>
  d.slices.reduce((total, s) => total + s.contribution!, 0);
const close = (actual: number, expected: number, slack = 1e-10) =>
  assert.ok(Math.abs(actual - expected) < slack, `${actual} ≉ ${expected}`);

test("a join of two groupings keeps the group of rows without a value on both sides", async () => {
  for (const op of ["left_join", "inner_join"]) {
    const { rows } = await run(turnover(op), ["region"]);
    const rates = new Map(plain(rows).map((r) => [r.region, r.turnover]));
    assert.equal(rates.get(null), 3 / 4, op);
    assert.equal(rates.get("north"), 1 / 10, op);
    const parts = await explained(turnover(op), "turnover", "region");
    assert.equal(parts.status === "explained" && parts.kind, "weighted_deviation", op);
  }
});

test("a join of records never matches two that both lack the key", async () => {
  const matched = recipe(
    "matched",
    [
      headcount[0]!,
      {
        id: "named",
        op: "aggregate",
        from: "gone",
        by: ["person", "region"],
        measures: { times: { op: "count", title: "次数" } },
      },
      exitSteps[0]!,
      {
        id: "with_exits",
        op: "left_join",
        left: "people",
        right: "named",
        on: ["person", "region"],
        right_prefix: "x_",
        org_attribution: "left",
      },
      {
        id: "counted",
        op: "aggregate",
        from: "with_exits",
        by: ["region"],
        measures: { hits: { op: "count", column: "x_times", title: "匹配" } },
      },
    ],
    "counted",
  );
  const hits = new Map(plain((await run(matched, undefined)).rows).map((r) => [r.region, r.hits]));
  assert.equal(hits.get("south"), 2);
  assert.equal(hits.get(null), 0);
});

test("a ratio is found through projections, defaults, guards and factors, and complements", async () => {
  const unit = (expr: string) =>
    recipe(
      "shaped",
      [
        ...headcount,
        { id: "calc", op: "derive", from: "hc", cols: { x: { expr, title: "x" } } },
        { id: "out", op: "select", from: "calc", cols: ["group_by", "x as y"] },
      ],
      "out",
    );
  for (const expr of [
    "headcount / 4",

    "safe_div(headcount, 4)",
    "coalesce(headcount / 4, 0)",
    "CASE WHEN headcount = 0 THEN NULL ELSE headcount / 4 END",
    "headcount / 4 * 100",
    "100 * headcount / 4",
  ]) {
    const spec = attributionPlan((await run(unit(expr), [])).checked, "y");
    assert.equal(spec.kind, "additive", expr);
  }
  const scaled = attributionPlan(
    (await run(unit("1 - headcount / (headcount * 2)"), [])).checked,
    "y",
  );
  assert.equal(scaled.kind, "weighted_ratio");
  for (const expr of [
    "headcount / headcount",
    "CASE WHEN headcount = 0 THEN NULL ELSE headcount / headcount END",
    "CASE WHEN headcount > 0 THEN headcount / headcount ELSE 0 END",
    "(headcount - headcount) / 4",
    "safe_div(headcount - headcount, 4)",
    "coalesce(headcount / headcount, 0)",
    "100 * (headcount / headcount)",
    "1 - headcount / headcount",
  ]) {
    assert.equal(
      attributionPlan((await run(unit(expr), [])).checked, "y").kind,
      "unsupported",
      expr,
    );
  }
  for (const expr of ["headcount - 4", "headcount * headcount", "coalesce(headcount, 0)"])
    assert.notEqual(
      attributionPlan((await run(unit(expr), [])).checked, "y").kind,
      "weighted_ratio",
    );
  assert.equal(
    attributionPlan((await run(engagement, [])).checked, "engaged_rate").kind,
    "weighted_ratio",
  );
});

test("a scaled ratio still conserves, since its factor moves into the numerator", async () => {
  const scaled = recipe(
    "scaled",
    [
      ...headcount,
      ...exitSteps,
      {
        id: "both",
        op: "left_join",
        left: "hc",
        right: "ex",
        on: ["group_by"],
        org_attribution: "left",
      },
      {
        id: "rated",
        op: "derive",
        from: "both",
        cols: { pct: { expr: "coalesce(leavers, 0) / headcount * 100", title: "离职率%" } },
      },
    ],
    "rated",
  );
  const parts = await explained(scaled, "pct", "region");
  assert.ok(parts.status === "explained" && parts.kind === "weighted_deviation");
  close(
    parts.slices.reduce((n, s) => n + s.deviation, 0),
    0,
  );
});

const side = (
  total: number,
  slices: [Scalar, number | null, number?, number?][],
  parts?: [number, number],
): AttributionSide => ({
  total: { value: total, ...(parts && { numerator: parts[0], denominator: parts[1] }) },
  slices: slices.map(([key, value, numerator, denominator]) => ({
    key,
    value,
    ...(parts && { numerator, denominator }),
  })),
});
const rated = (rows: [Scalar, number, number][]): AttributionSide => {
  const n = rows.reduce((t, r) => t + r[1], 0);
  const d = rows.reduce((t, r) => t + r[2], 0);
  return side(
    n / d,
    rows.map(([key, a, b]) => [key, b ? a / b : null, a, b]),
    [n, d],
  );
};

const dimension = { key: "org", title: "组织" };
const ratio = { kind: "weighted_ratio", denominator_title: "人数" } as const;
const additive = { kind: "additive" } as const;

test("a pure mix shift raises the overall rate by four points", () => {
  const d = decompose(
    dimension,
    ratio,
    rated([
      ["A", 2, 40],
      ["B", 15, 60],
    ]),
    rated([
      ["A", 3, 60],
      ["B", 10, 40],
    ]),
  );
  assert.ok(d.status === "explained" && d.kind === "weighted_change");
  close(d.rate_effect_total, 0);
  close(d.mix_effect_total, 0.04);
  close(d.midpoint, 0.15);
  assert.ok(isSameSign(d));
  close(
    d.slices.reduce((t, s) => t + s.share!, 0),
    1,
  );
});

test("small net changes survive cancellation of large opposing rate and mix effects", () => {
  const current = rated([
    ["A", 10, 10],
    ["B", 0, 19990],
  ]);
  for (const previous of [0, 10]) {
    const before = rated([
      ["A", 0, 19990],
      ["B", previous, 10],
    ]);
    const d = decompose(dimension, ratio, current, before);
    assert.ok(d.status === "explained" && d.kind === "weighted_change");
    const delta = (10 - previous) / 20000;
    assert.equal(
      d.slices.reduce((n, s) => n + s.contribution, 0),
      delta,
    );
    assert.ok(d.slices.some((s) => Math.abs(s.mix_effect) > 0.49));
    assert.ok(d.slices.every((s) => s.share === null));
  }
});

test("integer slices, differences, signed subtotals and net changes must be safe", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const balanced = (...values: number[]) =>
    side(
      0,
      values.map((n, i) => [i, n]),
    );
  const limits = balanced(max, -max);
  const subtotal = balanced(max, 1, -max, -1);
  for (const [now, before] of [
    [limits, balanced(-2, 2)],
    [subtotal],
    [subtotal, balanced(0, 0, 0, 0)],
    [side(max, [["a", max]]), side(-1, [["b", -1]])],
  ] as const) {
    assert.equal(decompose(dimension, additive, now, before).status, "unconserved");
  }
  assert.equal(decompose(dimension, additive, limits).status, "explained");
});

test("missing groups differ from null values, and cancelling changes have no shares", () => {
  const d = decompose(
    dimension,
    additive,
    side(30, [
      ["a", 18],
      ["b", 2],
      ["c", 10],
    ]),
    side(25, [
      ["a", 20],
      ["d", 5],
    ]),
  );
  assert.ok(d.status === "explained" && d.kind === "additive_change");
  assert.deepEqual([d.positive_total, d.negative_total, isSameSign(d)], [12, -7, false]);
  assert.ok(d.slices.every((s) => s.share === null));
  assert.equal(d.slices.find((s) => s.key === "d")!.current, null);
  assert.equal(
    decompose(
      dimension,
      additive,
      side(1, [
        ["a", 1],
        ["b", null],
      ]),
    ).status,
    "unconserved",
  );
  const zero = decompose(
    dimension,
    additive,
    side(0, [
      ["a", 1],
      ["b", -1],
    ]),
  );
  assert.ok(
    zero.status === "explained" &&
      zero.kind === "additive_structure" &&
      zero.slices.every((s) => s.share === null),
  );
});

test("integer and ratio checks reject even a one-person error and cannot change family", () => {
  assert.equal(
    decompose(dimension, additive, side(1_000_000, [["a", 999_999]])).status,
    "unconserved",
  );
  for (const s of [
    side(1, [["a", 1, 1, 1]], [2, 2]),
    side(1, [["a", null, 1, 1]], [1, 1]),
    side(0, [["a", 0, 0, 1]], [0, 1_000_000]),
    side(0, [["a", 0, 0, 999_999]], [0, 1_000_000]),
  ])
    assert.equal(decompose(dimension, ratio, s).status, "unconserved");
  assert.ok(pinnedDimensions({ filters: [{ column: "org", op: "is_null" }] }).has("org"));
});

test("an entity average weights only non-null values under the metric predicate", async () => {
  const unit = recipe(
    "avg_age",
    [
      headcount[0]!,
      {
        id: "age",
        op: "aggregate",
        from: "people",
        by: ["group_by"],
        measures: { avg_age: { op: "avg", column: "age", where: "fte > 0", title: "平均年龄" } },
      },
    ],
    "age",
  );
  const plan = attributionPlan((await run(unit, [])).checked, "avg_age");
  assert.ok(plan.kind === "weighted_ratio" && plan.level === "aggregate");
  assert.equal(plan.denominator_title, "有年龄记录数");
  assert.deepEqual(plan.denominator, {
    op: "count",
    column: "age",
    where: plan.numerator.op !== "safe_ratio" && plan.numerator.where,
    title: "有年龄记录数",
  });
  const parts = await explained(unit, "avg_age", "region");
  assert.ok(parts.status === "explained" && parts.kind === "weighted_deviation");
  close(parts.slices.find((s) => s.key === "north")!.weight, 6 / 13);
  assert.ok(parts.slices.every((s) => !("share" in s)));
});

test("cohort averages inherit additivity and order statistics never do", async () => {
  const unit = recipe(
    "periods",
    [
      headcount[0]!,
      { ...headcount[1], by: ["group_by", "region"] },
      {
        id: "overall",
        op: "aggregate",
        from: "hc",
        by: ["group_by"],
        measures: { avg_headcount: { op: "avg", column: "headcount", title: "月均人数" } },
      },
    ],
    "overall",
  );
  assert.equal(attributionPlan((await run(unit, [])).checked, "avg_headcount").kind, "additive");
  for (const op of ["min", "max", "quantile", "corr"]) {
    const metric = recipe(
      "unsupported",
      [
        headcount[0]!,
        {
          id: "agg",
          op: "aggregate",
          from: "people",
          by: ["group_by"],
          measures: {
            x: {
              op,
              column: "age",
              ...(op === "quantile" && { quantile: 0.5 }),
              ...(op === "corr" && { column_b: "engaged" }),
              title: "统计量",
            },
          },
        },
      ],
      "agg",
    );
    assert.equal(attributionPlan((await run(metric, [])).checked, "x").kind, "unsupported");
  }
});

test("a ratio's change splits into rate and mix, exactly, with new and vanished slices", () => {
  const now = rated([
    ["a", 30, 200],
    ["b", 9, 60],
    ["new", 12, 40],
    [null, 1, 7],
    ["idle", 0, 0],
  ]);
  const before = rated([
    ["a", 12, 150],
    ["b", 11, 90],
    ["gone", 8, 35],
    [null, 2, 5],
  ]);
  const split = decompose(dimension, ratio, now, before);
  assert.ok(split.status === "explained" && split.kind === "weighted_change");
  close(contributions(split), now.total.value! - before.total.value!);
  for (const s of split.slices) close(s.rate_effect! + s.mix_effect!, s.contribution!);
  const of = (key: Scalar) => split.slices.find((s) => s.key === key)!;
  const middle = (now.total.value! + before.total.value!) / 2;
  assert.deepEqual([of("new").status, of("new").rate_effect], ["new", 0]);
  close(of("new").contribution!, (40 / 307) * (12 / 40 - middle));
  assert.deepEqual([of("gone").status, of("gone").rate_effect], ["vanished", 0]);
  close(of("gone").contribution!, -(35 / 280) * (8 / 35 - middle));
  assert.equal(of("idle").contribution, 0);
  assert.ok(split.slices.every((s) => s.share === null));
});

test("Bennet parts add up over many random cohorts", () => {
  let seed = 7;
  const next = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  for (let round = 0; round < 200; round++) {
    const cohort = () =>
      rated(
        Array.from({ length: 12 }, (_, i): [string, number, number] => {
          const d = next(3) ? next(400) : 0;
          return [`s${i}`, d ? next(d + 1) : 0, d];
        }).concat([["base", 1, 10]]),
      );
    const [now, before] = [cohort(), cohort()];
    const split = decompose(dimension, ratio, now, before);
    assert.ok(split.status === "explained" && split.kind === "weighted_change");
    close(contributions(split), now.total.value! - before.total.value!);
  }
});

test("a ratio at one point has only weighted deviations which cancel", async () => {
  const split = await explained(engagement, "engaged_rate", "region");
  assert.ok(split.status === "explained" && split.kind === "weighted_deviation");
  close(
    split.slices.reduce((a, s) => a + s.deviation, 0),
    0,
  );
  assert.equal(split.slices.length, 3);
});

test("a support gate needs proof beyond matching totals", () => {
  const result = attributeDimension({
    dimension,
    family: additive,
    current: {
      total: { value: 5 },
      columns: { measure: "n" },
      run: {
        rows: [{ org: { value: "A" }, n: { value: 5 } }],
        suppression: {
          source_k: {},
          gates: [{ node_id: "n", k: 5, having_min_support: true, masked_columns: [] }],
        },
      },
    },
  });
  assert.deepEqual(result, { ...dimension, status: "protected", reason: PROTECTED_REASON });
});

test("a dimension holding a small group is withheld as a whole, and says nothing else", async () => {
  const using = catalogAt(5);
  const withheld = { key: "band", title: "band", status: "protected", reason: PROTECTED_REASON };
  // `band` is not a public key, so the group of two is dropped rather than masked.
  const people = recipe("plain_count", headcount, "hc");
  const dropped = await run(people, ["band"], { using });
  assert.deepEqual(
    plain(dropped.rows).map((r) => r.band),
    ["big", "mid"],
  );
  assert.equal(dropped.suppressed_cell_count, 0);
  for (const against of [undefined, "2025-11"]) {
    assert.deepEqual(
      await explained(engagement, "engaged_rate", "band", { using, against }),
      withheld,
    );
    assert.deepEqual(await explained(people, "headcount", "band", { using, against }), withheld);
  }
});

test("a ratio whose counted part is small is masked, and withholds its dimension", async () => {
  // Every organization has ten people, but only three or four of them are engaged.
  const using = catalogAt(5);
  const grouped = await run(engagement, ["org"], { using });
  assert.ok(grouped.suppressed_cell_count > 0);
  const parts = await explained(engagement, "engaged_rate", "org", { using });
  assert.deepEqual(Object.keys(parts).sort(), ["key", "reason", "status", "title"]);
  assert.equal(parts.status, "protected");
  const headcounts = await explained(recipe("plain_count", headcount, "hc"), "headcount", "org", {
    using,
  });
  assert.ok(headcounts.status === "explained" && headcounts.kind === "additive_structure");
});

test("a hidden total cannot be explained at all", async () => {
  const using = catalogAt(15);
  const columns = { measure: "engaged_rate" };
  assert.equal(attributionTotal(await run(engagement, [], { using }), columns), undefined);
  assert.ok(attributionTotal(await run(engagement, []), columns));
});

test("a stored attribution keeps its shape", async () => {
  const dimensions = [await explained(engagement, "engaged_rate", "region")];
  const payload = {
    run_id: "attr_1",
    base_run_id: "r1",
    calculation: "各组贡献之和为整体差值。",
    mode: "structure",
    title: "敬业率",
    trust_badge: "certified",
    publication_version: "v1",
    measure: {
      default_dimension: "region",
      key: "engaged_rate",
      title: "敬业率",
      quantity: "rate",
    },
    measures: [{ default_dimension: "region", key: "engaged_rate", title: "敬业率" }],
    current_label: "2026-11",
    current_total: 0.35,
    dimensions,
    available_dimensions: [{ key: "region", title: "region" }],
  };
  assert.deepEqual(AttributionPayloadSchema.parse(payload), payload);
  const {
    run_id: _,
    title: _t,
    trust_badge: _b,
    calculation: _c,
    current_label: _l,
    ...findings
  } = payload;
  assert.ok(AttributionFindingsSchema.safeParse(findings).success);
  assert.ok(AttributionPayloadSchema.safeParse({ ...payload, scope_changed: true }).success);
  assert.ok(!AttributionFindingsSchema.safeParse({ ...findings, scope_changed: true }).success);
  const other = decompose(dimension, additive, side(1, [["A", 1]]));
  for (const patch of [
    { measures: [] },
    { measures: [{ ...payload.measure, key: "other" }] },
    {
      measures: [...payload.measures, { ...payload.measure, key: "other", default_dimension: "" }],
    },
    {
      measure: { ...payload.measure, default_dimension: "unknown" },
      measures: [{ ...payload.measure, default_dimension: "unknown" }],
    },
    { scope_changed: false },
    { dimensions: [...dimensions, ...dimensions] },
    { available_dimensions: [] },
    { available_dimensions: [...payload.available_dimensions, ...payload.available_dimensions] },
    {
      dimensions: [...dimensions, other],
      available_dimensions: [...payload.available_dimensions, dimension],
    },
  ]) {
    assert.ok(!AttributionPayloadSchema.safeParse({ ...payload, ...patch }).success);
    assert.ok(!AttributionFindingsSchema.safeParse({ ...findings, ...patch }).success);
  }
  assert.ok(!AttributionPayloadSchema.safeParse({ ...payload, run_id: "r2" }).success);
  assert.ok(!AttributionPayloadSchema.safeParse({ ...payload, delta: 0 }).success);
  const change = decompose(
    { key: "region", title: "地区" },
    ratio,
    rated([
      ["A", 1, 2],
      ["B", 1, 2],
    ]),
    rated([
      ["A", 0, 2],
      ["B", 0, 2],
    ]),
  );
  assert.ok(change.status === "explained" && change.kind === "weighted_change");
  const comparison = {
    mode: "change",
    comparison_kind: "time",
    current_total: 0.5,
    reference_total: 0,
    delta: 0.5,
    dimensions: [change],
  };
  const shown = { ...payload, ...comparison, reference_label: "2026-10" };
  AttributionPayloadSchema.parse(shown);
  AttributionFindingsSchema.parse({ ...findings, ...comparison });
  for (const reference_label of [undefined, "", "  "]) {
    assert.ok(!AttributionPayloadSchema.safeParse({ ...shown, reference_label }).success);
  }
  const [first, second] = change.slices;
  for (const invalid of [
    { ...change, negative_total: -1 },
    ...[
      { key: second!.key },
      { weight: -1 },
      { reference_weight: -1 },
      { share: -1 },
      { share: 5 },
      { share: Infinity },
      { contribution: NaN },
    ].map((patch) => ({
      ...change,
      slices: [{ ...first, ...patch }, second],
    })),
  ]) {
    assert.ok(!AttributionPayloadSchema.safeParse({ ...shown, dimensions: [invalid] }).success);
    assert.ok(
      !AttributionFindingsSchema.safeParse({ ...findings, ...comparison, dimensions: [invalid] })
        .success,
    );
  }
  assert.ok(
    !AttributionPayloadSchema.safeParse({
      ...payload,
      mode: "change",
      comparison_kind: "time",
      reference_total: 0,
      delta: 0.35,
    }).success,
  );
});

test("the entry follows projected capabilities and only hides ordinary single-period counts", () => {
  const card = {
    columns: ["additive", "additive_signed", "weighted_ratio"].map((kind) => ({
      key: kind,
      role: "measure",
      scalar: "number",
      attribution: { kind, default_dimension: "org" },
    })),
  } as CrystalBoxPayload;
  assert.deepEqual(
    explainableMeasures(card).map((c) => c.key),
    ["additive_signed", "weighted_ratio"],
  );
});

test("conservation and share eligibility use the scale before cancellation", () => {
  for (const scale of [1, 1e-12, 1e-24]) {
    assert.equal(
      decompose(
        dimension,
        additive,
        side(
          scale,
          Array.from({ length: 5 }, (_, i) => [i, scale]),
        ),
      ).status,
      "unconserved",
    );
  }
  assert.equal(
    decompose(dimension, additive, side(2 ** 53, [["a", 2 ** 53]])).status,
    "unconserved",
  );
  const current = rated([
    ["a", 1_000_000_000.25, 3],
    ["b", -999_999_997.1, 4],
    ["c", 2.1, 9],
  ]);
  assert.equal(decompose(dimension, ratio, current).status, "explained");
  const before = side(1, [
    ["a", 0.5],
    ["b", 0.5],
  ]);
  for (const delta of [Number.EPSILON, 1e-10]) {
    const now = side(1 + delta, [
      ["a", 0.5 + delta + Number.EPSILON],
      ["b", 0.5],
    ]);
    const change = decompose(dimension, additive, now, before);
    assert.ok(change.status === "explained" && change.kind === "additive_change");
    assert.ok(change.slices.every((s) => s.share === null));
  }
});

test("canExploreAttribution permits only explained and unconserved dimensions while org scope holds", () => {
  const dims: AttributionDimension[] = [
    {
      key: "a",
      title: "A",
      status: "explained",
      kind: "additive_structure",
      positive_total: 1,
      negative_total: 0,
      slices: [],
    },
    { key: "b", title: "B", status: "unconserved", reason: "存在跨组重复" },
    { key: "c", title: "C", status: "protected", reason: PROTECTED_REASON },
    { key: "d", title: "D", status: "skipped", reason: "取值过多" },
  ];
  assert.deepEqual(
    dims.map((d) => canExploreAttribution({}, d)),
    [true, true, false, false],
  );
  assert.deepEqual(
    dims.map((d) => canExploreAttribution({ scope_changed: true }, d)),
    [false, false, false, false],
  );
});

test("attributionInsight reads all four breakdowns, non-explained statuses, ties and edge magnitudes", () => {
  const baseChange = (
    measure: Omit<AttributionPayload["measure"], "default_dimension">,
    delta: number,
    comparison_kind: "time" | "group" | "caliber" | "run" = "time",
  ) => ({
    run_id: "attr_1",
    base_run_id: "run_1",
    calculation: "计算说明",
    mode: "change" as const,
    comparison_kind,
    title: `${measure.title} · 归因拆解`,
    trust_badge: "certified" as const,
    publication_version: "v1",
    measure: { default_dimension: "org", ...measure },
    measures: [{ default_dimension: "org", ...measure }],
    current_label: "2026-11",
    reference_label: "2025-11",
    current_total: 1 + delta,
    reference_total: 1,
    delta,
    available_dimensions: [{ key: "org", title: "组织" }],
    dimensions: [],
  });
  const baseStructure = (
    measure: Omit<AttributionPayload["measure"], "default_dimension">,
    current_total: number,
  ) => ({
    run_id: "attr_2",
    base_run_id: "run_2",
    calculation: "计算说明",
    mode: "structure" as const,
    title: `${measure.title} · 归因拆解`,
    trust_badge: "certified" as const,
    publication_version: "v1",
    measure: { default_dimension: "org", ...measure },
    measures: [{ default_dimension: "org", ...measure }],
    current_label: "2026-11",
    current_total,
    available_dimensions: [{ key: "org", title: "组织" }],
    dimensions: [],
  });
  const rate = { key: "turnover", title: "离职率", quantity: "rate" as const };
  const tenure = { key: "avg_tenure", title: "平均司龄", quantity: "attribute" as const };
  const count = { key: "headcount", title: "在职人数", quantity: "stock" as const };
  const weightedDim = (own: number, mix: number, mixedSlices = true): AttributionDimension => ({
    key: "org",
    title: "组织",
    status: "explained",
    kind: "weighted_change",
    denominator_title: "在职人数",
    midpoint: 0.1,
    rate_effect_total: own,
    mix_effect_total: mix,
    positive_total: mixedSlices ? 0.05 : Math.max(own + mix, 0),
    negative_total: mixedSlices ? -0.04 : Math.min(own + mix, 0),
    slices: [
      {
        key: "A",
        status: "active",
        current: 0.1,
        reference: 0.08,
        contribution: own + mix,
        share: mixedSlices ? null : 1,
        rate_effect: own,
        mix_effect: mix,
        weight: 0.5,
        reference_weight: 0.5,
      },
    ],
  });

  // Non-explained statuses & empty slices
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.01), {
      key: "org",
      title: "组织",
      status: "protected",
      reason: PROTECTED_REASON,
    }),
    { summary: PROTECTED_REASON, clue: "受保护" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.01), {
      key: "org",
      title: "组织",
      status: "unconserved",
      reason: "存在跨组重复",
    }),
    { summary: "存在跨组重复", clue: "无法加总" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.01), {
      key: "org",
      title: "组织",
      status: "skipped",
      reason: "取值过多",
    }),
    { summary: "取值过多", clue: "已跳过" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(count, 0), {
      key: "org",
      title: "组织",
      status: "explained",
      kind: "additive_change",
      positive_total: 0,
      negative_total: 0,
      slices: [],
    }),
    { summary: "没有可展示的分组。", clue: "无分组" },
  );

  // weighted_change: real Demo pairs (mixed-sign slices must NOT truncate rate/mix insight)
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.0013), weightedDim(0.0267, -0.0254, true)),
    { summary: "体量构成抵消了大部分自身贡献。", clue: "+2.67 / −2.54" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.0013), weightedDim(-0.0254, 0.0267, true)),
    { summary: "各组自身抵消了大部分构成贡献。", clue: "−2.54 / +2.67" },
  );
  assert.deepEqual(attributionInsight(baseChange(rate, 0), weightedDim(0.0254, -0.0254, true)), {
    summary: "各组自身与体量构成方向相反，几乎相互抵消。",
    clue: "+2.54 / −2.54",
  });
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.0075), weightedDim(0.0077, -0.0002, true)),
    { summary: "整体变化主要来自各组自身。", clue: "+0.77 / −0.02" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, -0.0071), weightedDim(-0.0018, -0.0053, false)),
    { summary: "整体变化主要来自体量构成。", clue: "−0.18 / −0.53" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.0013), weightedDim(0.0007, 0.0006, false)),
    { summary: "各组自身和体量构成共同推高了整体。", clue: "+0.07 / +0.06" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, -0.0013), weightedDim(-0.0007, -0.0006, false)),
    { summary: "各组自身和体量构成共同拉低了整体。", clue: "−0.07 / −0.06" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.0013, "group"), weightedDim(0.0007, 0.0006, false)),
    { summary: "各组自身和体量构成共同形成了整体差异。", clue: "+0.07 / +0.06" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(rate, 0.0013, "caliber"), weightedDim(0.0007, 0.0006, false)),
    { summary: "各组自身和体量构成共同形成了整体口径差异。", clue: "+0.07 / +0.06" },
  );
  assert.deepEqual(attributionInsight(baseChange(rate, 0.0013), weightedDim(0.0013, 0, false)), {
    summary: "整体变化主要来自各组自身。",
    clue: "+0.13 / 0.00",
  });
  assert.deepEqual(attributionInsight(baseChange(tenure, 0.73), weightedDim(0.73, 0, false)), {
    summary: "整体变化主要来自各组自身。",
    clue: "+0.73 / 0",
  });
  assert.deepEqual(attributionInsight(baseChange(tenure, 0.73), weightedDim(0.37, 0.36, false)), {
    summary: "各组自身和体量构成共同推高了整体。",
    clue: "+0.37 / +0.36",
  });
  assert.deepEqual(
    attributionInsight(baseChange(tenure, 0.008), weightedDim(0.004, 0.004, false)),
    { summary: "自身贡献和构成贡献都较小。", clue: "0 / 0" },
  );
  assert.deepEqual(attributionInsight(baseChange(tenure, 0.001), weightedDim(0.001, 0, false)), {
    summary: "整体变化接近零。",
    clue: "0 / 0",
  });

  // additive_change: offsetting (+49/-1, +237/-189, non-time, near-zero net, tiny offset)
  const additiveChange = (pos: number, neg: number): AttributionDimension => ({
    key: "org",
    title: "组织",
    status: "explained",
    kind: "additive_change",
    positive_total: pos,
    negative_total: neg,
    slices: [
      {
        key: "A",
        status: "active",
        current: 100,
        reference: 100 - pos,
        contribution: pos,
        share: null,
      },
      {
        key: "B",
        status: "active",
        current: 100,
        reference: 100 - neg,
        contribution: neg,
        share: null,
      },
    ],
  });
  assert.deepEqual(attributionInsight(baseChange(count, 48), additiveChange(49, -1)), {
    summary: "整体以增加为主，减少的分组合计抵消了 1。",
    clue: "+49 / −1",
  });
  assert.deepEqual(attributionInsight(baseChange(count, -48), additiveChange(1, -49)), {
    summary: "整体以减少为主，增加的分组合计抵消了 1。",
    clue: "+1 / −49",
  });
  assert.deepEqual(attributionInsight(baseChange(count, 48), additiveChange(237, -189)), {
    summary: "各组增减大幅抵消，净增加 48。",
    clue: "+237 / −189",
  });
  assert.deepEqual(attributionInsight(baseChange(count, -48), additiveChange(189, -237)), {
    summary: "各组增减大幅抵消，净减少 48。",
    clue: "+189 / −237",
  });
  assert.deepEqual(attributionInsight(baseChange(count, 0), additiveChange(10, -10)), {
    summary: "各组正负贡献几乎相互抵消，整体几乎没有变化。",
    clue: "+10 / −10",
  });
  assert.deepEqual(attributionInsight(baseChange(count, 48, "group"), additiveChange(49, -1)), {
    summary: "整体以正向差异为主，反向分组合计抵消了 1。",
    clue: "+49 / −1",
  });
  assert.deepEqual(
    attributionInsight(baseChange(count, -48, "caliber"), additiveChange(189, -237)),
    {
      summary: "各组正负口径差异大幅抵消，净口径差异 −48。",
      clue: "+189 / −237",
    },
  );
  assert.deepEqual(attributionInsight(baseChange(tenure, 9.999), additiveChange(10, -0.001)), {
    summary: "整体以增加为主，反向分组的抵消幅度极小。",
    clue: "+10 / 0",
  });

  // additive_structure: offsetting & same-sign (lead > 50%, tied 50%/50%, dispersed, share null)
  const structureDim = (
    positive_total: number,
    negative_total: number,
    slices: { key: Scalar; contribution: number; share: number | null }[],
  ): AttributionDimension => ({
    key: "org",
    title: "组织",
    status: "explained",
    kind: "additive_structure",
    positive_total,
    negative_total,
    slices,
  });
  assert.deepEqual(
    attributionInsight(
      baseStructure(count, 45),
      structureDim(50, -5, [
        { key: "A", contribution: 50, share: null },
        { key: "B", contribution: -5, share: null },
      ]),
    ),
    { summary: "整体以正项为主，反向分组合计抵消了 5。", clue: "+50 / −5" },
  );
  assert.deepEqual(
    attributionInsight(
      baseStructure(count, -10),
      structureDim(40, -50, [
        { key: "A", contribution: -50, share: null },
        { key: "B", contribution: 40, share: null },
      ]),
    ),
    { summary: "各组正负项大幅抵消，净额 −10。", clue: "+40 / −50" },
  );
  assert.deepEqual(
    attributionInsight(
      baseStructure(count, 0),
      structureDim(10, -10, [
        { key: "A", contribution: 10, share: null },
        { key: "B", contribution: -10, share: null },
      ]),
    ),
    { summary: "正负分组几乎相互抵消，净额接近零。", clue: "+10 / −10" },
  );
  assert.deepEqual(
    attributionInsight(
      baseStructure(count, 100),
      structureDim(100, 0, [
        { key: "研发", contribution: 62, share: 0.62 },
        { key: "产品", contribution: 38, share: 0.38 },
      ]),
    ),
    { summary: "「研发」占总量的 62.0%。", clue: "最大组占 62.0%" },
  );
  assert.deepEqual(
    attributionInsight(
      baseStructure(count, 10000),
      structureDim(10000, 0, [
        { key: "A", contribution: 5004, share: 0.5004 },
        { key: "B", contribution: 4996, share: 0.4996 },
      ]),
    ),
    { summary: "最大组约占总量的一半。", clue: "最大组占 50.0%" },
  );
  assert.deepEqual(
    attributionInsight(baseChange(count, 10000, "time"), {
      key: "org",
      title: "组织",
      status: "explained",
      kind: "additive_change",
      positive_total: 10000,
      negative_total: 0,
      slices: [
        {
          key: "A",
          status: "active",
          current: 5004,
          reference: 0,
          contribution: 5004,
          share: 0.5004,
        },
        {
          key: "B",
          status: "active",
          current: 4996,
          reference: 0,
          contribution: 4996,
          share: 0.4996,
        },
      ],
    }),
    { summary: "最大组约占总变化的一半。", clue: "最大组占 50.0%" },
  );
  // Display-precision rounding to zero with only one side visible must not claim mutual offset.
  const wan = {
    key: "cost",
    title: "成本",
    quantity: "stock" as const,
    value_unit: { symbol: "元", scale: "万" as const },
  };
  assert.deepEqual(attributionInsight(baseChange(wan, 49, "time"), additiveChange(51, -2)), {
    summary: "按当前显示精度，整体变化接近零。",
    clue: "+0.01 / 0",
  });
  assert.deepEqual(
    attributionInsight(
      baseStructure(wan, 49),
      structureDim(51, -2, [
        { key: "A", contribution: 51, share: null },
        { key: "B", contribution: -2, share: null },
      ]),
    ),
    { summary: "按当前显示精度，整体净额接近零。", clue: "+0.01 / 0" },
  );
  assert.deepEqual(
    attributionInsight(
      baseStructure(count, 100),
      structureDim(100, 0, [{ key: "A", contribution: 100, share: null }]),
    ),
    { summary: "各组贡献同向。", clue: "100" },
  );
  assert.deepEqual(
    attributionInsight(
      baseStructure(tenure, 0.001),
      structureDim(0.001, 0, [{ key: "A", contribution: 0.001, share: 1 }]),
    ),
    { summary: "整体数值接近零。", clue: "接近零" },
  );

  // weighted_deviation: display-precision tie (Demo avg_age by legal_entity_name), unique max, zero
  const age = { key: "avg_age", title: "平均年龄", quantity: "attribute" as const };
  const deviationDim = (slices: [string, number][]): AttributionDimension => ({
    key: "legal_entity_name",
    title: "法人主体",
    status: "explained",
    kind: "weighted_deviation",
    denominator_title: "在职人数",
    slices: slices.map(([key, deviation]) => ({
      key,
      current: 30,
      weight: 0.5,
      gap: deviation * 2,
      deviation,
    })),
  });
  assert.deepEqual(
    attributionInsight(
      baseStructure(age, 31.2),
      deviationDim([
        ["主体A", -0.054267],
        ["主体B", 0.054267],
      ]),
    ),
    { summary: "有多个分组的加权偏离幅度并列最大（0.05）。", clue: "最大偏离幅度 0.05" },
  );
  assert.deepEqual(
    attributionInsight(
      baseStructure(age, 31.2),
      deviationDim([
        ["主体A", 0.42],
        ["主体B", -0.18],
      ]),
    ),
    { summary: "「主体A」的加权偏离幅度最大（+0.42）。", clue: "最大加权偏离 +0.42" },
  );
  assert.deepEqual(attributionInsight(baseStructure(age, 31.2), deviationDim([["主体A", 0.001]])), {
    summary: "各组加权偏离接近零。",
    clue: "偏离接近零",
  });
});
