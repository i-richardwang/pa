import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  attributeDimension,
  type AttributionRun,
  type AttributionSide,
  attributionTotal,
  decompose,
  extractRatioSpec,
  rankDimensions,
  RATIO_PARTS,
  withRatioParts,
} from "../src/engine/attribution.ts";
import { defineCatalog, type SourceSpec } from "../src/engine/catalog.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import type { AnalysisUnit } from "../src/engine/ir.ts";
import { UnitRegistry, unfold } from "../src/engine/lifecycle.ts";
import {
  type AttributionDimension,
  AttributionPayloadSchema,
  explainable,
  explainableMeasures,
  intrinsicDimensions,
  PROTECTED_REASON,
} from "../src/protocol/attribution.ts";
import type { CrystalBoxPayload, CrystalDimensionOption } from "../src/protocol/card.ts";
import type { Scalar } from "../src/protocol/types.ts";
import { plain, VIEWERS } from "./fixture.ts";

const instance = await DuckDBInstance.create(":memory:");
after(() => instance.closeSync());
const conn = await instance.connect();
try {
  // Region is missing for some people on both sides, and `tiny` holds two people.
  await conn.run(`
    CREATE TABLE staff AS SELECT 'p' || i AS person, 'O' || (i % 2) AS org,
        CASE WHEN i < 10 THEN 'north' WHEN i < 16 THEN 'south' ELSE NULL END AS region,
        CASE WHEN i < 2 THEN 'tiny' WHEN i < 12 THEN 'mid' ELSE 'big' END AS band,
        (i % 3 = 0)::INTEGER AS engaged, 1.0 AS fte, dt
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

const recipe = (id: string, steps: object[], output: string, params = true): AnalysisUnit =>
  compileHybridUnit({
    id,
    title: id,
    version: "1",
    status: "draft",
    space: "personal",
    params: params ? [{ name: "group_by", type: "dimensions", title: "分组", default: [] }] : [],
    steps,
    output,
  });
const headcount = [
  { id: "people", op: "scan", source: "staff", time: "at(clock)" },
  {
    id: "hc",
    op: "aggregate",
    from: "people",
    by: ["param(group_by)"],
    measures: { headcount: { op: "count_distinct", column: "person", title: "人数" } },
  },
];
const exitSteps = [
  { id: "gone", op: "scan", source: "exits", time: "at(clock)" },
  {
    id: "ex",
    op: "aggregate",
    from: "gone",
    by: ["param(group_by)"],
    measures: { leavers: { op: "count_distinct", column: "person", title: "离职" } },
  },
];
const turnover = (op: string) =>
  recipe(
    `turnover_${op}`,
    [
      ...headcount,
      ...exitSteps,
      { id: "both", op, left: "hc", right: "ex", on: ["param(group_by)"], org_attribution: "left" },
      {
        id: "rated",
        op: "derive",
        from: "both",
        cols: { rate: { expr: "coalesce(leavers, 0) / headcount", title: "离职率" } },
      },
      { id: "clean", op: "select", from: "rated", cols: ["param(group_by)", "rate as turnover"] },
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
      by: ["param(group_by)"],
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
): Promise<AttributionRun> {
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
    params: group_by ? { group_by } : {},
    require_aggregated: true,
  });
  assert.ok(executed.ok, JSON.stringify(executed));
  const { rows, meta, checked } = executed.result;
  return {
    rows,
    suppressed_cell_count: meta.suppressed_cell_count,
    suppression: checked.suppression,
  };
}

async function explained(
  unit: AnalysisUnit,
  measure: string,
  key: string,
  { using = catalog, against }: { using?: typeof catalog; against?: string } = {},
): Promise<AttributionDimension> {
  const ratio = extractRatioSpec(unfold(unit, new UnitRegistry()), measure);
  const target = ratio ? withRatioParts(unit, ratio) : unit;
  const columns = { measure, ...(ratio && RATIO_PARTS) };
  const side = async (at: string) => {
    const total = attributionTotal(await run(target, [], { at, using }), columns);
    assert.ok(total);
    return { total, run: await run(target, [key], { at, using }), columns };
  };
  return attributeDimension({
    dimension: { key, title: key },
    current: await side("2026-11"),
    ...(against && { reference: await side(against) }),
  });
}

const contributions = (d: Pick<Extract<AttributionDimension, { status: "explained" }>, "slices">) =>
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
    assert.equal(parts.status === "explained" && parts.conservation, "ratio_bennet", op);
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
    false,
  );
  const hits = new Map(plain((await run(matched, undefined)).rows).map((r) => [r.region, r.hits]));
  assert.equal(hits.get("south"), 2);
  assert.equal(hits.get(null), 0);
});

test("a ratio is found through projections, defaults, guards and factors, and only then", () => {
  const unit = (expr: string) =>
    recipe(
      "shaped",
      [
        ...headcount,
        { id: "calc", op: "derive", from: "hc", cols: { x: { expr, title: "x" } } },
        { id: "out", op: "select", from: "calc", cols: ["param(group_by)", "x as y"] },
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
    const spec = extractRatioSpec(unit(expr), "y");
    assert.equal(spec?.node_id, "calc", expr);
    assert.deepEqual(spec.selects, ["out"], expr);
  }
  for (const expr of ["headcount - 4", "1 - headcount / 4", "coalesce(headcount, 0)"])
    assert.equal(extractRatioSpec(unit(expr), "y"), undefined, expr);
  assert.equal(extractRatioSpec(unit("headcount / 4"), "missing"), undefined);
  assert.equal(extractRatioSpec(engagement, "engaged_rate")?.level, "aggregate");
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
        on: ["param(group_by)"],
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
  assert.ok(parts.status === "explained" && parts.conservation === "ratio_bennet");
  close(contributions(parts), 30);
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

test("an additive change is exactly the sum of its slices, whichever side they are on", () => {
  const split = decompose(
    side(30, [
      ["a", 18],
      ["b", 2],
      ["c", 10],
    ]),
    side(25, [
      ["a", 10],
      ["b", 9],
      ["d", 6],
    ]),
  );
  assert.equal(split.conservation, "additive");
  assert.equal(contributions(split), 5);
  assert.deepEqual(
    split.slices.map((s) => [s.key, s.status, s.contribution, s.share]),
    [
      ["c", "new", 10, 2],
      ["a", "active", 8, 1.6],
      ["b", "active", -7, -1.4],
      ["d", "vanished", -6, -1.2],
    ],
  );
  // Of the five gained, a slice of size 28 out of 55 would gain 28/11, and so on.
  const excess = [8 - 28 / 11, -7 - 1, 10 - 10 / 11, -6 - 6 / 11];
  assert.equal(split.signal?.kind, "divergence");
  close(split.signal.value, excess.reduce((t, v) => t + Math.abs(v), 0) / 2);
});

test("shares are withheld where the total vanishes or parts of it have both signs", () => {
  const still = decompose(
    side(5, [
      ["a", 3],
      ["b", 2],
    ]),
    side(5, [
      ["a", 2],
      ["b", 3],
    ]),
  );
  assert.deepEqual(
    still.slices.map((s) => s.share),
    [null, null],
  );
  const whole = decompose(
    side(10, [
      ["a", 6],
      ["b", 4],
    ]),
  );
  assert.deepEqual(
    whole.slices.map((s) => s.share),
    [0.6, 0.4],
  );
  const net = decompose(
    side(2, [
      ["a", 6],
      ["b", -4],
    ]),
  );
  assert.deepEqual(
    net.slices.map((s) => [s.contribution, s.share]),
    [
      [6, null],
      [-4, null],
    ],
  );
  const nothing = decompose(side(4, [["a", 4]]), side(4, [["a", 4]]));
  assert.deepEqual(nothing.signal, { kind: "divergence", value: 0 });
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
  const split = decompose(now, before);
  assert.equal(split.conservation, "ratio_bennet");
  close(contributions(split), now.total.value! - before.total.value!);
  for (const s of split.slices) close(s.rate_effect! + s.mix_effect!, s.contribution!);
  const of = (key: Scalar) => split.slices.find((s) => s.key === key)!;
  const middle = (now.total.value! + before.total.value!) / 2;
  assert.deepEqual([of("new").status, of("new").rate_effect], ["new", 0]);
  close(of("new").contribution!, (40 / 307) * (12 / 40 - middle));
  assert.deepEqual([of("gone").status, of("gone").rate_effect], ["vanished", 0]);
  close(of("gone").contribution!, -(35 / 280) * (8 / 35 - middle));
  assert.equal(of("idle").contribution, 0);
  close(
    split.slices.reduce((t, s) => t + s.share!, 0),
    1,
  );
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
    const split = decompose(now, before);
    if (split.conservation !== "ratio_bennet") continue;
    close(contributions(split), now.total.value! - before.total.value!);
  }
});

test("a ratio at one point splits into levels that sum to it and deviations that cancel", async () => {
  const split = await explained(engagement, "engaged_rate", "region");
  assert.ok(split.status === "explained" && split.conservation === "ratio_bennet");
  close(contributions(split), 7 / 20);
  close(
    split.slices.reduce((t, s) => t + s.deviation!, 0),
    0,
  );
  close(
    split.slices.reduce((t, s) => t + s.weight!, 0),
    1,
  );
  const ranked = split.slices.map((s) => Math.abs(s.deviation!));
  assert.deepEqual(
    ranked,
    ranked.toSorted((a, b) => b - a),
  );
});

test("a change measured on real runs conserves with groups that have no value", async () => {
  const split = await explained(turnover("left_join"), "turnover", "region", {
    against: "2025-11",
  });
  assert.ok(split.status === "explained");
  close(contributions(split), 6 / 20);
  assert.ok(split.slices.some((s) => s.key === null));
});

test("slices that sum to nothing are described, never apportioned", () => {
  const split = decompose(
    side(40, [
      ["a", 38],
      ["b", 45],
    ]),
    side(41, [
      ["a", 41],
      ["c", 40],
    ]),
  );
  assert.equal(split.conservation, "non_partitioning");
  assert.equal(split.signal, null);
  assert.ok(split.slices.every((s) => s.contribution === null && s.share === null));
  assert.deepEqual(
    split.slices.map((s) => s.delta),
    [-3, null, null],
  );
  // A slice counted in the numerator without any weight breaks the ratio's own law.
  const stray = side(
    0.5,
    [
      ["a", 0.4, 4, 10],
      ["b", null, 1, 0],
    ],
    [5, 10],
  );
  assert.equal(decompose(stray).conservation, "non_partitioning");
});

test("every slice is listed, largest first, and the signal covers them all", () => {
  const rows = Array.from({ length: 12 }, (_, i): [string, number] => [`s${i}`, i + 1]);
  const split = decompose(side(78, rows));
  assert.equal(split.conservation, "additive");
  assert.deepEqual(
    split.slices.map((s) => s.current),
    rows.map(([, n]) => n).toReversed(),
  );
  assert.deepEqual([split.total_slices, split.truncated], [12, false]);
  const herfindahl = rows.reduce((t, [, n]) => t + (n / 78) ** 2, 0);
  assert.equal(split.signal?.kind, "concentration");
  close(split.signal.value, (herfindahl - 1 / 12) / (1 - 1 / 12));
});

const strength = (current: AttributionSide, reference?: AttributionSide) => {
  const { signal } = decompose(current, reference);
  assert.ok(signal);
  return signal;
};

test("splitting a slice into parts that behave alike leaves the divergence as it was", () => {
  // The slice `a` as one group, or as `a1` and `a2` that hold three and one quarters of it.
  const parted = (rows: [string, number, number][]) =>
    rated(
      rows.flatMap(([key, n, d]): [string, number, number][] =>
        key === "a"
          ? [
              ["a1", (n * 3) / 4, (d * 3) / 4],
              ["a2", n / 4, d / 4],
            ]
          : [[key, n, d]],
      ),
    );
  const now: [string, number, number][] = [
    ["a", 40, 200],
    ["b", 6, 120],
    ["c", 9, 80],
  ];
  const before: [string, number, number][] = [
    ["a", 12, 160],
    ["b", 10, 140],
    ["c", 8, 100],
  ];
  const whole = strength(rated(now));
  assert.equal(whole.kind, "divergence");
  assert.ok(whole.value > 0);
  close(strength(parted(now)).value, whole.value);
  const moved = strength(rated(now), rated(before));
  assert.ok(moved.kind === "divergence" && moved.value > 0);
  close(strength(parted(now), parted(before)).value, moved.value);

  const counts = strength(
    side(60, [
      ["a", 40],
      ["b", 20],
    ]),
    side(50, [
      ["a", 24],
      ["b", 26],
    ]),
  );
  assert.ok(counts.value > 0);
  const partedCounts = strength(
    side(60, [
      ["a1", 30],
      ["a2", 10],
      ["b", 20],
    ]),
    side(50, [
      ["a1", 18],
      ["a2", 6],
      ["b", 26],
    ]),
  );
  close(partedCounts.value, counts.value);
});

test("a dimension whose slices all follow the total tells nothing, however few they are", () => {
  const even: [string, number, number][] = [
    ["x", 30, 300],
    ["y", 10, 100],
  ];
  const doubled = even.map(([key, n, d]): [string, number, number] => [key, 2 * n, d]);
  close(strength(rated(even)).value, 0);
  close(strength(rated(doubled), rated(even)).value, 0, 1e-9);
  const people = (scale: number) =>
    side(4 * scale, [
      ["x", 3 * scale],
      ["y", scale],
    ]);
  close(strength(people(11), people(10)).value, 0);
  for (const count of [1, 2, 3, 40]) {
    const rows = Array.from({ length: count }, (_, i): [string, number] => [`s${i}`, 5]);
    const signal = strength(side(5 * count, rows));
    assert.equal(signal.kind, "concentration");
    close(signal.value, 0);
  }
  close(
    strength(
      side(7, [
        ["x", 7],
        ["y", 0],
      ]),
    ).value,
    1,
  );
});

test("few slices do not outrank many that differ, in a ratio or in its change", () => {
  const few = rated([
    ["full", 49, 490],
    ["part", 1, 10],
  ]);
  const many = rated([
    ["0-1", 28, 100],
    ["1-3", 14, 120],
    ["3-5", 6, 130],
    ["5-10", 2, 100],
    ["10+", 0, 50],
  ]);
  const settled = rated([
    ["0-1", 9, 100],
    ["1-3", 11, 120],
    ["3-5", 10, 130],
    ["5-10", 7, 100],
    ["10+", 3, 50],
  ]);
  const settledFew = rated([
    ["full", 39, 490],
    ["part", 1, 10],
  ]);
  for (const [one, other] of [
    [decompose(few), decompose(many)],
    [decompose(few, settledFew), decompose(many, settled)],
  ] as const) {
    const ranked = rankDimensions([
      { key: "employment", title: "employment", status: "explained", ...one },
      { key: "tenure", title: "tenure", status: "explained", ...other },
    ]);
    assert.deepEqual(
      ranked.map((d) => d.key),
      ["tenure", "employment"],
    );
  }
});

test("a ratio held whole by one slice is still a ratio, and tells nothing", () => {
  const { conservation, signal } = decompose(
    rated([
      ["all", 5, 50],
      ["nobody", 0, 0],
    ]),
  );
  assert.deepEqual([conservation, signal], ["ratio_bennet", { kind: "divergence", value: 0 }]);
});

test("dimensions rank by signal, then key; what conserves nothing comes after", () => {
  const dim = (key: string, value: number | null): AttributionDimension => ({
    key,
    title: key,
    status: "explained",
    conservation: value === null ? "non_partitioning" : "additive",
    signal: value === null ? null : { kind: "divergence", value },
    slices: [],
    total_slices: 0,
    truncated: false,
  });
  const withheld = (key: string, status: "protected" | "skipped"): AttributionDimension => ({
    key,
    title: key,
    status,
    reason: "",
  });
  const ranked = rankDimensions([
    withheld("a", "skipped"),
    withheld("z", "protected"),
    dim("loose", null),
    dim("wide", 0.4),
    dim("tie_b", 0.9),
    dim("tie_a", 0.9),
  ]);
  assert.deepEqual(
    ranked.map((d) => d.key),
    ["tie_a", "tie_b", "wide", "loose", "z", "a"],
  );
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
  assert.ok(headcounts.status === "explained" && headcounts.conservation === "additive");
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
    mode: "structure",
    title: "敬业率",
    trust_badge: "certified",
    publication_version: "v1",
    measure: { key: "engaged_rate", title: "敬业率", quantity: "rate" },
    measures: [{ key: "engaged_rate", title: "敬业率" }],
    current_label: "2026-11",
    current_total: 0.35,
    dimensions,
    unexplored: [],
  };
  assert.deepEqual(AttributionPayloadSchema.parse(payload), payload);
  assert.ok(!AttributionPayloadSchema.safeParse({ ...payload, run_id: "r2" }).success);
});

test("explainable requires a single total: intrinsic axes must be pinned to one value and a split axis must remain", () => {
  const dims: CrystalDimensionOption[] = [
    { key: "status", title: "状态", scalar: "string", groupable: true },
    { key: "org", title: "组织", scalar: "string", groupable: true },
    { key: "fte", title: "FTE", scalar: "number", groupable: false },
  ];
  const makeCard = (patch: Partial<CrystalBoxPayload> = {}): CrystalBoxPayload =>
    ({
      run_id: "run_1",
      trust_badge: "certified",
      title: "在职分布",
      clock: { kind: "point", at: "2026-11" },
      publication_version: "v1",
      effective_watermarks: {},
      view_spec: {
        id: "v1",
        title: "在职分布",
        space: "personal",
        metrics: [{ unit_id: "m_status" }],
        group_by: [],
      },
      columns: [
        { key: "status", title: "状态", scalar: "string", role: "dimension", suppressible: false },
        { key: "n", title: "人数", scalar: "number", role: "measure", suppressible: true },
      ],
      rows: [{ status: { value: "在职" }, n: { value: 10 } }],
      meta: {
        vintage: "v1",
        clock_points: ["2026-11"],
        effective_watermarks: {},
        suppressed_cell_count: 0,
      },
      reading: {
        measures: [],
        uses: {
          n: {
            key: "n",
            unit_id: "m_status",
            version: "1",
            title: "人数",
            status: "certified",
            measure_key: "n",
            site: { step: "n" },
            reading: { measures: [], uses: {} },
            bound_args: {
              group_by: { title: "分组", type: "dimensions", value: [] },
            },
          },
        },
      },
      run_facts: { clock_points: ["2026-11"], view_filters: [], gates: [] },
      can_drilldown: false,
      controls: { dimensions: dims, org_hierarchy: [], membership_only: false },
      ...patch,
    }) as CrystalBoxPayload;

  // Unpinned intrinsic axis cannot yield a single total.
  assert.equal(explainable(makeCard()), false);
  // Multi-value `in` does not pin to a single value.
  assert.equal(
    explainable(
      makeCard({
        view_spec: {
          ...makeCard().view_spec,
          filters: [{ column: "status", op: "in", values: ["在职", "试用"] }],
        },
      }),
    ),
    false,
  );
  // Pinning with `eq` or single-value `in` unlocks attribution when another groupable dim remains.
  for (const filter of [
    { column: "status", op: "eq" as const, value: "在职" },
    { column: "status", op: "in" as const, values: ["在职"] },
  ]) {
    const pinned = makeCard({ view_spec: { ...makeCard().view_spec, filters: [filter] } });
    assert.equal(explainable(pinned), true);
    assert.equal(explainable(pinned, { dimensions: [dims[0]!, dims[2]!] }), false);
  }

  // Peer comparison where the reference unpins the intrinsic axis is not explainable.
  const peerUnpinned = makeCard({
    view_spec: {
      ...makeCard().view_spec,
      filters: [{ column: "status", op: "eq", value: "在职" }],
    },
    comparison: {
      kind: "peer",
      current_label: "在职",
      reference_label: "全部",
      comparable: true,
      formula: "current - reference",
      reference_run_id: "run_0",
      reference_clock: { kind: "point", at: "2026-11" },
      reference_row_count: 2,
      measure_pairs: [
        { current: { key: "n", title: "人数" }, reference: { key: "n", title: "人数" } },
      ],
      deltas: [],
      suppressed_delta_count: 0,
      slice: { filters: [] },
    },
  });
  assert.equal(explainable(peerUnpinned), false);

  // Mixed card: one measure has an unpinned intrinsic axis, another binds it explicitly.
  const base = makeCard();
  const mixed = makeCard({
    columns: [
      ...base.columns,
      { key: "total", title: "总人数", scalar: "number", role: "measure", suppressible: true },
    ],
    reading: {
      ...base.reading,
      uses: {
        ...base.reading.uses,
        total: {
          ...base.reading.uses.n!,
          key: "total",
          unit_id: "m_total",
          measure_key: "total",
          site: { step: "total" },
          bound_args: {
            group_by: { title: "分组", type: "dimensions", value: ["status"] },
          },
        },
      },
    },
  });
  assert.deepEqual(
    explainableMeasures(mixed).map((c) => c.key),
    ["total"],
  );
  assert.equal(explainable(mixed, { measure: "n" }), false);
  assert.equal(explainable(mixed, { measure: "total" }), true);

  // Caller-required grouping (e.g. a multi-period stock period) stays in intrinsicDimensions
  // and keeps that measure unexplainable even when pinned, while sibling measures stay explainable.
  const requiredPeriodCard = makeCard({
    view_spec: { ...base.view_spec, group_by: ["status", "org_name"] },
    columns: [
      ...base.columns,
      { key: "org_name", title: "组织", scalar: "string", role: "dimension", suppressible: false },
      { key: "total", title: "总人数", scalar: "number", role: "measure", suppressible: true },
    ],
    reading: {
      ...base.reading,
      uses: {
        n: {
          ...base.reading.uses.n!,
          bound_args: {
            group_by: {
              title: "分组",
              type: "dimensions",
              value: ["status", "org_name"],
              required: ["status"],
            },
          },
        },
        total: {
          ...base.reading.uses.n!,
          key: "total",
          unit_id: "m_total",
          measure_key: "total",
          site: { step: "total" },
          bound_args: {
            group_by: { title: "分组", type: "dimensions", value: ["status", "org_name"] },
          },
        },
      },
    },
  });
  assert.deepEqual(
    intrinsicDimensions(requiredPeriodCard, "n")?.map((c) => c.key),
    ["status"],
  );
  assert.deepEqual(
    intrinsicDimensions(requiredPeriodCard, "total")?.map((c) => c.key),
    [],
  );
  assert.deepEqual(
    explainableMeasures(requiredPeriodCard).map((c) => c.key),
    ["total"],
  );
  assert.equal(explainable(requiredPeriodCard, { measure: "n" }), false);
  const pinnedRequired = {
    ...requiredPeriodCard,
    view_spec: {
      ...requiredPeriodCard.view_spec,
      filters: [{ column: "status", op: "eq" as const, value: "在职" }],
    },
  };
  assert.equal(explainable(pinnedRequired, { measure: "n" }), false);
  assert.equal(explainable(pinnedRequired, { measure: "total" }), true);
});
