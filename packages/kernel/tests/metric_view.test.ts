import assert from "node:assert/strict";
import { after, test } from "node:test";
import { boundArguments } from "../src/engine/definition.ts";
import { buildExploreGuide } from "../src/engine/instructions.ts";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import { columnSource, composeView } from "../src/engine/view.ts";
import { certify, resolveArtifactClock, unfold, UnitRegistry } from "../src/engine/lifecycle.ts";
import { defineCatalog } from "../src/engine/catalog.ts";
import { censorScopes, projectRunFacts } from "../src/engine/run_facts.ts";
import { executeUnit, type ExecuteInput } from "../src/engine/executor.ts";
import { extractPolicy } from "../src/engine/policy.ts";
import { logicDigest } from "../src/engine/digest.ts";
import { parseUnit, type AnalysisUnit } from "../src/engine/ir.ts";
import { resolveUnitsClock, typeCheck } from "../src/engine/type_checker.ts";
import {
  agentScope,
  cardCalls,
  cardGrouping,
  columnDefinition,
  regroupable,
  requiredGroupBy,
} from "../src/protocol/card.ts";
import {
  DefinitionSchema,
  formatGovernanceGate,
  formatRowStep,
  resolveLeafLabels,
  RunFactsSchema,
  termText,
  type Definition,
} from "../src/protocol/reading.ts";
import { openingView, ViewSpecSchema, type ViewSpec } from "../src/protocol/view_spec.ts";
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
      extra: { op: "count", title: "记录数" },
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
  DefinitionSchema.parse(result.result.reading);
  const run_facts = projectRunFacts(result.result, censorScopes(result.result.checked)).run_facts;
  RunFactsSchema.parse(run_facts);
  return { ...result.result, run_facts };
}
/** The formula of the measure `key`, with what it refers to by key. */
function formulaOf({ measures, figures, uses }: Definition, key: string) {
  const keys = [figures, uses].flatMap((part) => Object.keys(part));
  const labels = Object.fromEntries(keys.map((k) => [k, k]));
  return termText(measures.find((m) => m.key === key)!.formula, { labels });
}
const labelsOf = (reading: Definition) => resolveLeafLabels(undefined, reading);
const stepsOf = (reading: Definition, id: string) => {
  const words = { labels: labelsOf(reading) };
  return reading.rows[id]!.steps.map((step) => formatRowStep(step, words));
};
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
  const sealed = certify(copy, { version: "2", validation: ctx, domain: "  数量 " });
  assert.ok(sealed.ok);
  assert.equal(sealed.unit.domain, "数量");
  assert.equal(sealed.unit.primary_measure, total.primary_measure);
});

test("a unit travels through calls and aliases without rescaling an operand or changing additivity", async () => {
  const people = { symbol: "人", scale: "万" };
  const perPerson = { symbol: "条/人" };
  const records = metric("records", "记录量", "entries", [
    scan,
    {
      id: "counts",
      op: "aggregate",
      from: "raw",
      by: ["param(dims)"],
      measures: {
        n: { op: "count_distinct", column: "employee_id", title: "人数", value_unit: people },
        entries: { op: "count", title: "记录量", value_unit: { symbol: "条" } },
      },
    },
  ]);
  const average = metric("entries_per_person", "人均记录量", "average", [
    { ...call, unit_id: records.id, id: "from_records" },
    {
      id: "calc",
      op: "derive",
      from: "from_records",
      cols: {
        each: { expr: "entries / n", title: "人均记录量", value_unit: perPerson },
      },
    },
    { id: "pass", op: "select", from: "calc", cols: ["param(dims)", "each as average"] },
  ]);
  const view = compose([{ unit_id: average.id, as: "per_person" }, { unit_id: records.id }], {
    group_by: [],
  });
  const result = await run(view.unit, view);
  for (const cols of [
    view.columns,
    result.columns,
    view.reading.measures,
    result.reading.measures,
  ]) {
    const first = cols.find((c) => c.key === "per_person")!;
    assert.equal(first.quantity, "rate");
    assert.deepEqual(first.value_unit, perPerson);
    assert.deepEqual(cols.find((c) => c.key === "entries")?.value_unit, { symbol: "条" });
  }
  const reading = view.reading.uses.per_person!.reading;
  assert.deepEqual(reading.uses["from_records.n"]!.reading.measures[0]!.value_unit, people);
  assert.equal(result.rows[0]!.per_person!.value, 1);
});

test("a lone metric keeps every measure, drill lineage, derived diff and trust precedence", async () => {
  const single = compose([population], { group_by: [] });
  assert.deepEqual(
    single.parts.map((part) => part.unit),
    [total],
  );
  assert.equal(single.primary_measure, "people");
  assert.equal(single.unit.id, single.view_spec.id);
  const direct = await run(single.unit, single);
  const out = direct.checked.output.type;
  assert.ok(out.layer === "cohort" && out.columns.people?.drill_source);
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
  assert.equal(d.parts[0]?.unit, derived);
  assert.equal(d.trust_badge, "derived");
  assert.equal(single.diffs, undefined);
  const [change, ...others] = d.diffs!;
  assert.deepEqual(others, []);
  assert.deepEqual(
    [change!.use_id, change!.unit_id, change!.title],
    ["people", "subset", "局部人数"],
  );
  const { equivalence, changes, steps, metadata } = change!.diff;
  assert.equal(equivalence, "calculation");
  assert.deepEqual(
    changes.map((c) => [c.part, c.step?.step, c.affects.map((a) => a.figure ?? a.measure)]),
    [["rows", "scope", ["people", "counted.people", "extra", "counted.extra"]]],
  );
  assert.deepEqual(
    steps.map((s) => s.site.step),
    ["counted", "scope"],
  );
  assert.deepEqual(metadata, [{ field: "title", before: "在册人数", after: "局部人数" }]);
  const mixed = compose([answers, { unit_id: derived.id, as: "size" }]);
  assert.equal(mixed.trust_badge, "derived");
  assert.deepEqual(mixed.diffs, [{ ...change, use_id: "size" }]);
  // A name a change reaches is found in the definition of the column its metric yields.
  const called = mixed.reading.uses.size!;
  assert.deepEqual([called.unit_id, called.measure_key], ["subset", "people"]);
  assert.equal(columnDefinition(mixed, "size")?.diff, mixed.diffs![0]!.diff);
  assert.equal(columnDefinition(mixed, "responses")?.diff, undefined);
  assert.ok(called.reading.figures[changes[0]!.affects[1]!.figure!]);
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
    group_by: ["org_name"],
    filters: [{ column: "org_name", op: "in", values: ["Org A"] }],
  });
  assert.equal(view.trust_badge, "certified");
  const result = await run(view.unit, view);
  assert.deepEqual(
    result.columns.map((c) => c.key),
    ["org_name", "responses", "constructor"],
  );
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]!.org_name!.value, "Org A");
  const { reading, run_facts } = result;
  assert.equal(reading.org_context, undefined);
  assert.deepEqual(
    reading.measures.map((m) => [m.key, formulaOf(reading, m.key)]),
    [
      ["responses", "responses"],
      ["constructor", "constructor"],
    ],
  );
  assert.deepEqual(
    Object.values(reading.uses).map((u) => [u.key, u.measure_key, u.reading.org_context]),
    [
      ["responses", "responses", "问卷组织"],
      ["constructor", "people", "月末快照组织"],
    ],
  );
  assert.deepEqual(
    run_facts.view_filters.map(({ filter }) => filter),
    view.view_spec.filters,
  );
  assert.ok(run_facts.gates.some((gate) => gate.kind === "anonymous" && gate.k === 5));
  assert.equal(run_facts.watermarks.length, 2);
  assert.ok(!DefinitionSchema.safeParse({ ...reading, extra: 1 }).success);
  assert.ok(!RunFactsSchema.safeParse({ ...run_facts, extra: 1 }).success);
});

test("a column leads back to its metric's own definition, however the view calls it", () => {
  const own = compose([population]).reading.uses.people!.reading;
  for (const [metrics, options, key] of [
    [[{ ...population, as: "size" }], {}, "size"],
    [[{ ...population, measures: "primary" }], {}, "people"],
    [[answers, population], {}, "people"],
    [[answers, { ...population, as: "size" }], {}, "size"],
    [[population], { filters: [slice], limit: 1 }, "people"],
  ] as [ViewSpec["metrics"], Partial<ViewSpec>, string][]) {
    const view = compose(metrics, options);
    const column = columnDefinition(view, key)!;
    assert.deepEqual(column.reading, own);
    assert.deepEqual(
      [column.unit_id, column.version, column.title, column.status, column.measure_key],
      [total.id, "1", "在册人数", "certified", "people"],
    );
    assert.equal(columnSource(view, key)?.unit, total);
    assert.equal(regroupable(view), true);
  }
  // Every measure of one call comes from that call, and is told by its own key.
  const all = compose([answers, { ...population, measures: "all" }]);
  assert.deepEqual(
    cardCalls(all).map((use) => use.key),
    ["responses", "people"],
  );
  assert.equal(columnDefinition(all, "extra")?.measure_key, "extra");
  assert.deepEqual(
    [columnSource(all, "extra")?.index, columnSource(all, "extra")?.measure],
    [1, "extra"],
  );
  assert.equal(columnDefinition(all, "org_name"), undefined);
  assert.equal(columnSource(all, "toString"), undefined);
});

test("calls of one metric are told apart by the arguments that differ, and keep them when moved", async () => {
  const promoted = registry.register(
    compileHybridUnit({
      id: "promoted_in",
      title: "当年晋升人数",
      primary_measure: "promoted",
      status: "certified",
      space: "certified",
      params: [
        { name: "dims", type: "dimensions", title: "分组", default: ["org_name"] },
        { name: "promo_year", type: "year", title: "晋升年份", default: 2024 },
      ],
      steps: [
        { id: "events", op: "scan", source: "promotions", time: "all_history" },
        {
          id: "of_year",
          op: "filter",
          from: "events",
          where: "YEAR(promotion_date) = param(promo_year)",
        },
        {
          id: "counted",
          op: "aggregate",
          from: "of_year",
          by: ["param(dims)"],
          measures: {
            promoted: { op: "count_distinct", column: "employee_id", title: "晋升人数" },
          },
        },
      ],
    }),
  );
  const cohort = (promo_year: number) => ({
    unit_id: promoted.id,
    as: `y${promo_year}`,
    params: { promo_year },
  });
  const orders = [
    [cohort(2024), cohort(2025)],
    [cohort(2025), cohort(2024)],
  ];
  for (const metrics of orders) {
    const view = compose(metrics);
    const { columns } = await run(view.unit, view);
    for (const year of [2024, 2025]) {
      const title = `晋升人数（晋升年份 ${year}）`;
      assert.equal(columns.find((c) => c.key === `y${year}`)?.title, title);
      assert.equal(view.reading.measures.find((m) => m.key === `y${year}`)?.title, title);
      assert.deepEqual(columnDefinition(view, `y${year}`)?.bound_args.promo_year, {
        title: "晋升年份",
        type: "year",
        has_default: true,
        value: year,
      });
    }
  }
  // The definition speaks of the parameter; only its call says which year.
  const [a, b] = [2024, 2025].map(
    (year) => columnDefinition(compose(orders[0]!), `y${year}`)!.reading,
  );
  assert.deepEqual(a, b);
});

test("a view regroups only when every metric in it does", () => {
  const fixed = registry.register(
    compileHybridUnit({
      id: "fixed_org",
      title: "固定分组",
      primary_measure: "heads",
      steps: [
        scan,
        {
          id: "a",
          op: "aggregate",
          from: "raw",
          by: ["org_name"],
          measures: { heads: { op: "count" } },
        },
      ],
    }),
  );
  assert.equal(regroupable(compose([population, answers])), true);
  const pinned = { unit_id: fixed.id };
  assert.equal(regroupable(compose([pinned])), false);
  assert.deepEqual(cardGrouping(compose([pinned])), {
    axes: ["org_name"],
    fixed: ["org_name"],
    extra: [],
    required: [],
  });
  assert.equal(compose([pinned], { group_by: ["org_name"] }).view_spec.group_by, undefined);
  for (const metrics of [
    [population, pinned],
    [pinned, population],
  ]) {
    const mixture = compose(metrics);
    assert.equal(regroupable(mixture), false);
    assert.deepEqual(mixture.view_spec.group_by, ["org_name"]);
    assert.deepEqual(cardGrouping(mixture), {
      axes: ["org_name"],
      fixed: ["org_name"],
      extra: [],
      required: ["org_name"],
    });
  }
});

test("fixed output axes align the rows without becoming dimensions of the denominator", async () => {
  const byOrg = metric("org_counts", "各组织人数", "members", [
    scan,
    {
      id: "counts",
      op: "aggregate",
      from: "raw",
      by: ["param(dims)", "org_name"],
      measures: { members: { op: "count_distinct", column: "employee_id", title: "组织人数" } },
    },
  ]);
  const byOrgShare = metric("org_share", "组织人数占比", "fraction", [
    { ...call, id: "part", unit_id: byOrg.id },
    { ...call, id: "overall" },
    { id: "matched", op: "left_join", left: "part", right: "overall", on: ["param(dims)"] },
    {
      id: "computed",
      op: "derive",
      from: "matched",
      cols: {
        fraction: { title: "占比", expr: "safe_div(members, people)", value_unit: "percent" },
      },
    },
    { id: "out", op: "select", from: "computed", cols: ["param(dims)", "org_name", "fraction"] },
  ]);
  const refs = [byOrg, byOrgShare].map(({ id }) => ({ unit_id: id }));
  for (const group_by of [[], ["job_level"]]) {
    for (const metrics of [refs, refs.toReversed()]) {
      const view = compose(metrics, { group_by });
      assert.deepEqual(view.view_spec.group_by, group_by);
      const repeated = compose(metrics, { group_by: ["org_name", ...group_by] });
      assert.deepEqual(repeated.view_spec, view.view_spec);
      assert.deepEqual(cardGrouping(repeated), {
        fixed: ["org_name"],
        extra: group_by,
        required: [],
        axes: ["org_name", ...group_by],
      });
      assert.deepEqual(repeated.unit, view.unit);
      assert.deepEqual(repeated.reading, view.reading);
      const result = await run(view.unit, view);
      const keys = result.columns.filter((c) => c.role === "dimension").map((c) => c.key);
      assert.deepEqual(keys, [...group_by, "org_name"]);
      const rows = plain(result.rows);
      assert.ok(rows.length > 1);
      for (const row of rows) {
        const total = rows
          .filter((other) => other.job_level === row.job_level)
          .reduce((sum, other) => sum + Number(other.members), 0);
        assert.equal(row.fraction, Number(row.members) / total);
      }
      const sliced = compose([refs[1]!], {
        group_by: [...group_by, "org_name"],
        filters: [slice],
      });
      assert.deepEqual(
        plain((await run(sliced.unit, sliced)).rows),
        rows.filter((r) => r.org_name === slice.value).map(({ members: _, ...row }) => row),
      );
    }
    for (const metrics of [
      [refs[0]!, population],
      [population, refs[0]!],
    ])
      assert.throws(() => compose(metrics, { group_by }), /输出分组与视图不一致/);
  }
  // The ordinary count must bind the fixed key to align with the share.
  assert.deepEqual(compose(refs).view_spec.group_by, []);
  for (const metrics of [
    [refs[1]!, population],
    [population, refs[1]!],
  ]) {
    const together = compose(metrics, { group_by: ["org_name"] });
    assert.deepEqual(together.view_spec.group_by, ["org_name"]);
    assert.deepEqual(cardGrouping(together), {
      fixed: ["org_name"],
      extra: [],
      required: ["org_name"],
      axes: ["org_name"],
    });
    assert.deepEqual(together.reading.uses.fraction!.bound_args.dims!.value, []);
    assert.deepEqual(together.reading.uses.people!.bound_args.dims!.value, ["org_name"]);
    const rows = plain((await run(together.unit, together)).rows);
    const sum = rows.reduce((n, row) => n + Number(row.people), 0);
    for (const row of rows) assert.equal(row.fraction, Number(row.people) / sum);
  }
});

test("a called share keeps its denominator through regrouping, editing and filtering", async () => {
  const grouped = (id: string, by: string[], measure: string) => ({
    id,
    op: "aggregate",
    from: "raw",
    by,
    measures: { [measure]: { op: "count_distinct", column: "employee_id", title: "人数" } },
  });
  const parts = [
    scan,
    grouped("num", ["param(dims)", "org_name"], "members"),
    grouped("den", ["param(dims)"], "people"),
    { id: "aligned", op: "left_join", left: "num", right: "den", on: ["param(dims)"] },
    {
      id: "calc",
      op: "derive",
      from: "aligned",
      cols: {
        fraction: { expr: "safe_div(members, people)", title: "占比", value_unit: "percent" },
      },
    },
  ];
  const metricOf = (id: string, axis: string) =>
    metric(id, "组织占比", "fraction", [
      ...parts,
      { id: "result", op: "select", from: "calc", cols: ["param(dims)", axis, "fraction"] },
    ]);
  const org = metricOf("member_share", "org_name");
  const renamed = metricOf("renamed_share", "org_name as team");
  const peak = (id: string, source: AnalysisUnit, dims: string | string[]) =>
    metric(id, "最大占比", "peak", [
      { ...call, id: "input", unit_id: source.id, args: { dims } },
      {
        id: "summary",
        op: "aggregate",
        from: "input",
        by: ["param(dims)"],
        measures: { peak: { op: "max", column: "fraction", title: "最大占比" } },
      },
    ]);
  const sorted = (numbers: number[]) => numbers.toSorted((a, b) => a - b);
  const fractions = async (unit: AnalysisUnit, dims: string[]) => {
    const result = await run(unit, { params: { dims } });
    return sorted(plain(result.rows).map((r) => Number(r[unit.primary_measure!])));
  };
  const expected = sorted([5 / 11, 6 / 11]);
  for (const [unit, key] of [
    [org, "org_name"],
    [renamed, "team"],
  ] as const) {
    assert.deepEqual(await fractions(unit, [key]), expected);
    assert.deepEqual(await fractions(unit, ["org_name"]), expected);
    const nested = peak(`peak_${key}`, unit, "param(dims)");
    const literal = peak(`literal_${key}`, unit, [key]);
    for (const base of [nested, literal]) {
      const opened = unfold(base, registry);
      const edited = compileHybridUnit(formatHybridUnit(opened));
      assert.equal(
        logicDigest(base, registry, fx.catalog),
        logicDigest(edited, registry, fx.catalog),
      );
      for (const variant of [base, opened, edited])
        assert.deepEqual(await fractions(variant, [key]), expected);
    }
    const view = compose([{ unit_id: nested.id }], {
      group_by: [key],
      filters: [{ ...slice, column: key }],
    });
    const rows = plain((await run(view.unit, view)).rows);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.peak, 6 / 11);
    assert.deepEqual(await fractions(nested, []), [6 / 11]);
  }
  const omitted = metric("default_member_share", "默认组织占比", "fraction", [
    { ...call, id: "ratio", unit_id: org.id, args: {} },
  ]);
  assert.deepEqual(await fractions(omitted, []), expected);
  assert.deepEqual(await fractions(unfold(omitted, registry), []), expected);
  const nested = peak("scoped_peak", org, "param(dims)");
  const summary = nested.nodes.at(-1)!;
  assert.equal(summary.op, "aggregate");
  // Hand-writing both reductions in one scope lets the grouping reach both branches.
  const oneScope = parseUnit({
    ...nested,
    nodes: [...org.nodes, { ...summary, input: org.output }],
  });
  assert.deepEqual(await fractions(oneScope, ["org_name"]), [1, 1]);
  assert.notEqual(
    logicDigest(nested, registry, fx.catalog),
    logicDigest(oneScope, registry, fx.catalog),
  );
  const wrapper = metric("wrapped_member_share", "转发占比", "fraction", [
    { ...call, id: "source", unit_id: org.id },
  ]);
  const twice = peak("nested_peak", wrapper, "param(dims)");
  const byJob = await fractions(org, ["job_level"]);
  assert.deepEqual(await fractions(twice, ["org_name", "job_level"]), byJob);
  const result = await run(twice, { params: { dims: ["org_name", "job_level"] } });
  const nestedUse = result.checked.nodes.find((step) => step.node.id === "input")!.callee!;
  assert.deepEqual(boundArguments(result.checked, nestedUse).dims!.value, ["job_level"]);
  assert.deepEqual(result.checked.params.dims, ["org_name", "job_level"]);
});

test("a required period can be supplied without grouping a share denominator by its fixed key", async () => {
  const stock = (id: string, by: string[]) => ({
    id,
    op: "aggregate",
    from: "raw",
    by,
    measures: { [id]: { op: "sum", column: "fte", title: "全职当量" } },
  });
  const unit = metric("fte_by_period", "各月全职当量占比", "fraction", [
    { ...scan, time: "during(clock - 2 month, clock)" },
    stock("members", ["param(dims)", "org_name"]),
    stock("total", ["param(dims)"]),
    { id: "aligned", op: "left_join", left: "members", right: "total", on: ["param(dims)"] },
    {
      id: "result",
      op: "derive",
      from: "aligned",
      cols: { fraction: { expr: "safe_div(members,total)", title: "占比", value_unit: "percent" } },
    },
  ]);
  const refs = [{ unit_id: unit.id }];
  assert.throws(() => compose(refs, { group_by: [] }), /ADDITIVITY_VIOLATION/);
  assert.throws(() => compose(refs, { group_by: ["job_level"] }), /ADDITIVITY_VIOLATION/);
  const explicit = compose(refs, { group_by: ["org_name", "snapshot_month"] });
  assert.deepEqual(compose(refs).view_spec, explicit.view_spec);
  for (const metrics of [
    [...refs, population],
    [population, ...refs],
  ]) {
    const minimal = compose(metrics);
    assert.deepEqual(minimal.view_spec.group_by, ["org_name", "snapshot_month"]);
    assert.deepEqual(minimal.reading.uses.fraction!.bound_args.dims!.value, ["snapshot_month"]);
  }
  assert.deepEqual(explicit.view_spec.group_by, ["snapshot_month"]);
  assert.deepEqual([...explicit.parts[0]!.checked.fixed_dimensions], ["org_name"]);
  assert.deepEqual([...explicit.parts[0]!.checked.required_dimensions], ["snapshot_month"]);
  assert.deepEqual(explicit.reading.uses.fraction!.bound_args.dims, {
    title: "分组",
    type: "dimensions",
    value: ["snapshot_month"],
    required: ["snapshot_month"],
  });
  assert.deepEqual(cardGrouping(explicit), {
    required: ["snapshot_month"],
    fixed: ["snapshot_month", "org_name"],
    extra: [],
    axes: ["snapshot_month", "org_name"],
  });
  assert.deepEqual(agentScope({ ...explicit, clock: ctx.clock }).required_group_by, [
    "snapshot_month",
  ]);
  assert.doesNotThrow(() => DefinitionSchema.parse(explicit.reading));
  assert.throws(
    () =>
      DefinitionSchema.parse({
        ...explicit.reading,
        uses: {
          fraction: {
            ...explicit.reading.uses.fraction!,
            bound_args: {
              dims: {
                title: "分组",
                type: "dimensions",
                value: ["snapshot_month"],
                required: ["job_level"],
              },
            },
          },
        },
      }),
    /required 只能用于 dimensions/,
  );

  // Adding an extra dimension keeps snapshot_month required; clearing or switching extra groups works.
  const withLevel = compose(refs, { group_by: ["snapshot_month", "job_level"] });
  assert.deepEqual(cardGrouping(withLevel), {
    required: ["snapshot_month"],
    fixed: ["snapshot_month", "org_name"],
    extra: ["job_level"],
    axes: ["snapshot_month", "org_name", "job_level"],
  });
  const cleared = compose(refs, { group_by: requiredGroupBy(withLevel) });
  assert.deepEqual(cardGrouping(cleared), {
    required: ["snapshot_month"],
    fixed: ["snapshot_month", "org_name"],
    extra: [],
    axes: ["snapshot_month", "org_name"],
  });
  const switched = compose(refs, { group_by: [...requiredGroupBy(withLevel), "department_id"] });
  assert.deepEqual(cardGrouping(switched), {
    required: ["snapshot_month"],
    fixed: ["snapshot_month", "org_name"],
    extra: ["department_id"],
    axes: ["snapshot_month", "org_name", "department_id"],
  });

  const result = await run(explicit.unit, explicit);
  const rows = plain(result.rows);
  assert.ok(rows.some((row) => Number(row.fraction) > 0 && Number(row.fraction) < 1));
  for (const row of rows) {
    const all = rows
      .filter((r) => r.snapshot_month === row.snapshot_month)
      .reduce((sum, r) => sum + Number(r.members), 0);
    assert.equal(row.total, all);
  }
});

test("required caller grouping tracks multi-metric, aliases and nested calls without false locks", async () => {
  const multiScan = { ...scan, time: "during(clock - 2 month, clock)" };
  const fteSum = metric("period_fte_sum", "各月全职当量", "total_fte", [
    multiScan,
    {
      id: "summed",
      op: "aggregate",
      from: "raw",
      by: ["param(dims)"],
      measures: { total_fte: { op: "sum", column: "fte", title: "全职当量" } },
    },
  ]);

  // Multi-metric view + metric alias: required combines alignment (org_name) and additivity (snapshot_month).
  const mixed = compose(
    [
      { unit_id: "fte_by_period", as: "fte_share" },
      { unit_id: total.id, as: "hc" },
    ],
    { group_by: ["org_name", "snapshot_month", "job_level"] },
  );
  assert.deepEqual(mixed.reading.uses.fte_share!.bound_args.dims!.required, ["snapshot_month"]);
  assert.equal(mixed.reading.uses.hc!.bound_args.dims!.required, undefined);
  assert.deepEqual(cardGrouping(mixed), {
    required: ["org_name", "snapshot_month"],
    fixed: ["org_name", "snapshot_month"],
    extra: ["job_level"],
    axes: ["org_name", "snapshot_month", "job_level"],
  });
  const mixedCleared = compose(mixed.view_spec.metrics, { group_by: requiredGroupBy(mixed) });
  assert.deepEqual(cardGrouping(mixedCleared).extra, []);
  const mixedSwitched = compose(mixed.view_spec.metrics, {
    group_by: [...requiredGroupBy(mixed), "department_id"],
  });
  assert.deepEqual(cardGrouping(mixedSwitched).extra, ["department_id"]);

  // Period column alias (derive copy and select rename): locks the supplied alias, not a hardcoded column.
  const derivedAlias = metric("derived_period_fte", "派生月份全职当量", "total_fte", [
    multiScan,
    { id: "copy", op: "derive", from: "raw", cols: { report_month: { expr: "snapshot_month" } } },
    {
      id: "summed",
      op: "aggregate",
      from: "copy",
      by: ["param(dims)"],
      measures: { total_fte: { op: "sum", column: "fte", title: "全职当量" } },
    },
  ]);
  const renamedAlias = metric("renamed_period_fte", "重命名月份全职当量", "total_fte", [
    multiScan,
    {
      id: "ren",
      op: "select",
      from: "raw",
      cols: ["snapshot_month as report_month", "fte", "org_name", "job_level"],
    },
    {
      id: "summed",
      op: "aggregate",
      from: "ren",
      by: ["param(dims)"],
      measures: { total_fte: { op: "sum", column: "fte", title: "全职当量" } },
    },
  ]);
  for (const unit of [derivedAlias, renamedAlias]) {
    const view = compose([{ unit_id: unit.id }], { group_by: ["report_month", "job_level"] });
    assert.deepEqual(cardGrouping(view), {
      required: ["report_month"],
      fixed: ["report_month"],
      extra: ["job_level"],
      axes: ["report_month", "job_level"],
    });
  }
  // Passing both aliases of the same period locks only one witness so the redundant alias stays removable.
  const bothAliases = compose([{ unit_id: derivedAlias.id }], {
    group_by: ["report_month", "snapshot_month"],
  });
  assert.deepEqual(cardGrouping(bothAliases), {
    required: ["report_month"],
    fixed: ["report_month"],
    extra: ["snapshot_month"],
    axes: ["report_month", "snapshot_month"],
  });

  // Nested calls: forwarded dims preserves required; literal dims collapsed via avg does not lock;
  // literal dims kept in output is fixed (inherent), not required_dimensions.
  const forwarded = registry.register(
    compileHybridUnit({
      id: "wrapped_period_fte",
      title: "转发各月全职当量",
      primary_measure: "total_fte",
      params: [{ name: "outer_dims", type: "dimensions", title: "分组", default: [] }],
      steps: [{ id: "inner", op: "call", unit_id: fteSum.id, args: { dims: "param(outer_dims)" } }],
    }),
  );
  const fwdView = compose([{ unit_id: forwarded.id }], {
    group_by: ["snapshot_month", "job_level"],
  });
  assert.deepEqual([...fwdView.parts[0]!.checked.required_dimensions], ["snapshot_month"]);
  assert.deepEqual(cardGrouping(fwdView), {
    required: ["snapshot_month"],
    fixed: ["snapshot_month"],
    extra: ["job_level"],
    axes: ["snapshot_month", "job_level"],
  });

  const nestedCollapsedAvg = metric("nested_avg_fte", "月均全职当量（嵌套）", "avg_fte", [
    {
      id: "monthly",
      op: "call",
      unit_id: fteSum.id,
      version: "1",
      args: { dims: ["snapshot_month"] },
    },
    {
      id: "collapsed",
      op: "aggregate",
      from: "monthly",
      by: ["param(dims)"],
      measures: { avg_fte: { op: "avg", column: "total_fte", title: "月均全职当量" } },
    },
  ]);
  const collapsedView = compose([{ unit_id: nestedCollapsedAvg.id }], { group_by: [] });
  assert.deepEqual([...collapsedView.parts[0]!.checked.required_dimensions], []);
  assert.equal(collapsedView.reading.uses.avg_fte!.bound_args.dims!.required, undefined);

  const nestedLiteralKept = metric("literal_period_fte", "固定月度全职当量", "total_fte", [
    {
      id: "monthly",
      op: "call",
      unit_id: fteSum.id,
      version: "1",
      args: { dims: ["snapshot_month"] },
    },
  ]);
  const literalView = compose([{ unit_id: nestedLiteralKept.id }], { group_by: [] });
  assert.deepEqual([...literalView.parts[0]!.checked.fixed_dimensions], ["snapshot_month"]);
  assert.deepEqual([...literalView.parts[0]!.checked.required_dimensions], []);
  assert.deepEqual(cardGrouping(literalView), {
    required: [],
    fixed: ["snapshot_month"],
    extra: [],
    axes: ["snapshot_month"],
  });

  // Counterexamples that must NOT lock: single-period stock, same-period during stock,
  // deduped multi-period stock, aggregate-then-collapse monthly avg, and non-stock with month default.
  const singleStock = registry.register(
    compileHybridUnit({
      id: "single_stock_month_default",
      title: "单期全职当量",
      primary_measure: "total_fte",
      params: [{ name: "dims", type: "dimensions", title: "分组", default: ["snapshot_month"] }],
      steps: [
        scan,
        {
          id: "summed",
          op: "aggregate",
          from: "raw",
          by: ["param(dims)"],
          measures: { total_fte: { op: "sum", column: "fte", title: "全职当量" } },
        },
      ],
    }),
  );
  const samePeriodStock = metric("same_period_stock", "当月区间全职当量", "total_fte", [
    { ...scan, time: "during(start_of_month(clock), clock)" },
    {
      id: "summed",
      op: "aggregate",
      from: "raw",
      by: ["param(dims)"],
      measures: { total_fte: { op: "sum", column: "fte", title: "全职当量" } },
    },
  ]);
  const dedupedStock = metric("deduped_stock", "去重跨期全职当量", "total_fte", [
    multiScan,
    {
      id: "latest",
      op: "dedupe",
      from: "raw",
      by: ["employee_id"],
      order: ["snapshot_month desc"],
      keep: "first",
    },
    {
      id: "summed",
      op: "aggregate",
      from: "latest",
      by: ["param(dims)"],
      measures: { total_fte: { op: "sum", column: "fte", title: "全职当量" } },
    },
  ]);
  const nonStockDefault = registry.register(
    compileHybridUnit({
      id: "non_stock_month_default",
      title: "跨期去重人数",
      primary_measure: "people",
      params: [{ name: "dims", type: "dimensions", title: "分组", default: ["snapshot_month"] }],
      steps: [
        multiScan,
        {
          id: "counted",
          op: "aggregate",
          from: "raw",
          by: ["param(dims)"],
          measures: { people: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    }),
  );
  for (const unit of [singleStock, samePeriodStock, dedupedStock, nonStockDefault]) {
    const view = compose([{ unit_id: unit.id }], { group_by: ["snapshot_month"] });
    assert.deepEqual([...view.parts[0]!.checked.required_dimensions], [], unit.id);
    assert.equal(view.reading.uses[unit.primary_measure!]!.bound_args.dims!.required, undefined);
    assert.deepEqual(cardGrouping(view), {
      required: [],
      fixed: [],
      extra: ["snapshot_month"],
      axes: ["snapshot_month"],
    });
    assert.doesNotThrow(() => compose([{ unit_id: unit.id }], { group_by: [] }), unit.id);
  }
  const monthlyAvg = metric("monthly_avg_fte", "月均全职当量", "avg_fte", [
    multiScan,
    {
      id: "monthly",
      op: "aggregate",
      from: "raw",
      by: ["param(dims)", "snapshot_month"],
      measures: { month_fte: { op: "sum", column: "fte", title: "月度全职当量" } },
    },
    {
      id: "avg",
      op: "aggregate",
      from: "monthly",
      by: ["param(dims)"],
      measures: { avg_fte: { op: "avg", column: "month_fte", title: "月均全职当量" } },
    },
  ]);
  const avgView = compose([{ unit_id: monthlyAvg.id }], { group_by: ["org_name"] });
  assert.deepEqual([...avgView.parts[0]!.checked.required_dimensions], []);
  assert.deepEqual(cardGrouping(avgView), {
    required: [],
    fixed: [],
    extra: ["org_name"],
    axes: ["org_name"],
  });
});

test("fixed metric keys keep their declared order after a matching grouping is submitted", () => {
  const fixed = registry.register(
    compileHybridUnit({
      id: "fixed_org_job",
      title: "按组织和职级统计人数",
      steps: [
        scan,
        {
          id: "a",
          op: "aggregate",
          from: "raw",
          by: ["org_name", "job_level"],
          measures: { heads: { op: "count" } },
        },
      ],
    }),
  );
  const view = compose([{ unit_id: fixed.id }], { group_by: ["job_level", "org_name"] });
  assert.equal(view.view_spec.group_by, undefined);
  assert.deepEqual(
    view.columns.map((c) => c.key),
    ["org_name", "job_level", "heads"],
  );
  assert.deepEqual(compose(view.view_spec.metrics).unit, view.unit);
});

test("an axis used only inside a metric or fixed by just one union branch stays selectable", () => {
  const byOrg = {
    id: "by_org",
    op: "aggregate",
    from: "raw",
    by: ["param(dims)", "org_name"],
    measures: { n: { op: "count", title: "人数" } },
  };
  const projected = metric("extra_columns", "人数", "n", [
    scan,
    byOrg,
    { id: "out", op: "select", from: "by_org", cols: ["param(dims)", "n"] },
  ]);
  const stacked = metric("multiple_counts", "多组人数", "n", [
    scan,
    byOrg,
    { ...byOrg, id: "other", by: ["param(dims)"] },
    { id: "all", op: "union", mode: "all", inputs: ["by_org", "other"] },
  ]);
  for (const unit of [projected, stacked]) {
    const view = compose([{ unit_id: unit.id }], { group_by: ["org_name"] });
    assert.deepEqual(view.view_spec.group_by, ["org_name"]);
    assert.deepEqual(
      view.columns.map((c) => c.key),
      ["org_name", "n"],
    );
  }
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
        viewer: VIEWERS.noPerf,
        view: {
          id: "private_view",
          title: "筛选",
          space: "personal",
          metrics: [population],
          filters: [{ ...slice, column: "perf_rating" }],
        },
      }),
    /ACCESS_UNAUTHORIZED/,
  );
});

test("filtered nested shares preserve the global denominator and the readings of what they call", async () => {
  const baseline = await run(outer);
  const view = compose([{ unit_id: outer.id, as: "percentage" }], {
    group_by: ["org_name"],
    filters: [slice],
  });
  const result = await run(view.unit, view);
  const value = plain(result.rows)[0]!.percentage;
  assert.equal(value, plain(baseline.rows).find((row) => row.org_name === "Org A")!.pct);
  assert.ok(Number(value) > 0 && Number(value) < 100);
  const { percentage } = result.reading.uses;
  assert.deepEqual([percentage?.unit_id, percentage?.measure_key], [outer.id, "pct"]);
  for (const reading of [percentage!.reading, baseline.reading]) {
    assert.equal(formulaOf(reading, "pct"), "ratio.share × 100");
    const { title, reading: shared } = reading.uses["ratio.share"]!;
    assert.equal(title, "人数占比");
    assert.equal(
      formulaOf(shared, "share"),
      "［all_groups.people 非空 时取 part.people（缺失时按 0 计算） ÷ all_groups.people；否则为空］",
    );
    assert.deepEqual(
      Object.values(shared.uses).map((u) => [u.unit_id, u.overall, u.bound_args.dims!.value]),
      [
        [total.id, true, []],
        [total.id, undefined, ["org_name"]],
      ],
    );
  }
  assert.deepEqual(result.run_facts.gates, []);
  assert.deepEqual(
    result.run_facts.view_filters.map(({ filter }) => filter),
    [slice],
  );
  assert.deepEqual(baseline.run_facts.view_filters, []);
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
              title: "高职级占比",
              numerator: { ...headcount, title: "高职级人数", where: "job_level = 'P8'" },
              denominator: { ...headcount, title: "在册人数" },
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
  const { reading } = await run(gap);
  assert.equal(formulaOf(reading, "gap"), "each.rate − all.rate");
  assert.equal(reading.uses["all.rate"]!.overall, true);
  assert.deepEqual(labelsOf(reading), {
    "each.rate": "高职级占比",
    "all.rate": "高职级占比（整体）",
  });
});

test("a nested metric excludes immature rows only from the measures that used those rows", async () => {
  const local = new UnitRegistry();
  local.register(total);
  const guarded = local.register(retention18mUnit());
  const mixed = local.register(
    compileHybridUnit({
      id: "mixed_cohorts",
      title: "人员与晋升",
      steps: [
        { ...call, id: "staff", args: { dims: [] } },
        { op: "call", id: "promoted", unit_id: guarded.id, args: {} },
        {
          op: "left_join",
          id: "aligned",
          left: "staff",
          right: "promoted",
          on: [],
          org_attribution: { mode: "left" },
        },
        {
          op: "derive",
          id: "calculated",
          from: "aligned",
          cols: { not_retained: "cohort - retained" },
        },
        {
          op: "select",
          id: "out",
          from: "calculated",
          cols: ["people", "retained as promoted_people", "not_retained"],
        },
      ],
    }),
  );
  const view = composeView({
    registry: local,
    catalog: fx.catalog,
    view: { id: "summary", title: "人员概览", space: "personal", metrics: [{ unit_id: mixed.id }] },
  });
  const result = await run(view.unit, { ...view, registry: local });
  const gates = result.run_facts.gates.filter((g) => g.kind === "censored");
  assert.deepEqual(
    gates.map((g) => g.columns),
    [["promoted_people", "not_retained"]],
  );
});

test("a run reports only the protections that took effect, and a reading the rules in force", async () => {
  const result = await run(retention18mUnit());
  assert.deepEqual(
    Object.values(result.reading.rows)[0]!.steps.map((step) => step.r),
    ["read", "dedupe", "survival", "horizon"],
  );
  const censored = ({ run_facts }: typeof result) =>
    run_facts.gates.filter((gate) => gate.kind === "censored").map(formatGovernanceGate);
  assert.ok(result.meta.censored_counts.some((c) => c.count));
  assert.match(
    censored(result).join(),
    /^晋升后 18 个月保留率 · 未满 18 个月观察期的样本已自动排除（\d+ 条）$/,
  );
  // Several observation points are each accounted for.
  const series = await run(retention18mUnit(), {
    clock: { kind: "series", points: ["2026-10", "2026-11"] },
  });
  const [october, november] = series.meta.censored_counts.map((c) => c.count);
  const counts = `2026年10月 ${october} 条、2026年11月 ${november} 条`;
  assert.deepEqual(censored(series), [
    `晋升后 18 个月保留率 · 未满 18 个月观察期的样本已自动排除（${counts}）`,
  ]);
  const catalog = structuredClone(fx.catalog);
  const source = catalog.sources.staff_snapshot!;
  source.columns.employee_type!.title = "是否属于常规范围";
  if (source.default_predicate?.kind === "binary")
    source.default_predicate.right = { kind: "lit", value: "否" };
  const r = await run(
    { ...total, status: "draft", space: "personal" },
    { catalog, viewer: VIEWERS.orgB },
  );
  assert.deepEqual(stepsOf(r.reading, "raw"), [
    "读取「员工月末快照」观察月末，仅含 是否属于常规范围 = 否",
  ]);
  assert.deepEqual(r.run_facts.gates, [
    { kind: "viewer_scope", clauses: [{ orgs: ["Org B"], dept_ids: [] }] },
  ]);
});

test("four references share one scan and denominator, with exact cell agreement", async () => {
  const metrics = [0, 1, 2, 3].map((i) => ({ unit_id: share.id, as: `share_${i}` }));
  const view = compose(metrics, { group_by: ["org_name"] });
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
  const uses = Object.values(result.reading.uses);
  assert.deepEqual(
    uses.map((u) => [u.key, u.site.step, u.unit_id]),
    metrics.map((m) => [m.as, m.as, m.unit_id]),
  );
  assert.equal(new Set(result.reading.measures.map((m) => m.formula.fp)).size, 1);
  assert.deepEqual(labelsOf(uses[0]!.reading), {
    "part.people": "在册人数",
    "all_groups.people": "在册人数（整体）",
  });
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

test("a reading keeps guards, zero fills and the source of the branch a figure comes from", async () => {
  const catalog = defineCatalog({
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

  const noPiiViewer = VIEWERS.all;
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
        raw_cnt: { op: "count_distinct", column: "employee_id", title: "盘点人数" },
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
  assert.equal(
    formulaOf(dedupeRes.reading, "hp_base"),
    "［agg.assessed > 0 时取 agg.raw_cnt；否则为空］",
  );
  assert.partialDeepStrictEqual(dedupeRes.reading.figures["agg.raw_cnt"], {
    site: { step: "agg", title: "盘点人数" },
    fn: "count_distinct",
    of: { t: "column", column: "employee_id", title: "工号" },
  });
  assert.equal(stepsOf(dedupeRes.reading, "d").at(-1), "按工号去重，快照月份降序取首条");

  const rightDerived = metric("right_derived", "问卷答卷数", "resp_cnt", [
    { id: "left_base", op: "scan", source: "staff_snapshot", time: "at(clock)" },
    {
      id: "left_agg",
      op: "aggregate",
      from: "left_base",
      by: ["param(dims)"],
      measures: { base_n: { op: "count", title: "在册记录" } },
    },
    {
      id: "right_agg",
      op: "survey_summarize",
      source: "enps_survey",
      time: "latest_on_or_before(clock)",
      by: ["param(dims)"],
      measures: {
        raw_resp: { op: "count_distinct", column: "response_id", title: "答卷数" },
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
  const { rows, figures, result: outputSteps } = rightRes.reading;
  assert.equal(formulaOf(rightRes.reading, "resp_cnt"), "right_agg.raw_resp（缺失时按 0 计算）");
  assert.equal(figures["right_agg.raw_resp"]!.site.title, "答卷数");
  assert.partialDeepStrictEqual(rows["right_agg.answers"]!.steps, [
    { r: "read", source: "enps_survey", time_label: "截至观察时点最新一期" },
    { r: "anonymous_survey" },
  ]);
  // The groups the answers are set beside decide which rows there are.
  assert.partialDeepStrictEqual(outputSteps, [{ r: "match", keep: "left", with: "right_agg" }]);
});

test("single-metric Top N preserves certification, drill lineage and the metric's own reading", async () => {
  const direct = await run(total);
  const sort = [{ column: "people", direction: "asc" }] as const;
  const view = compose([population], { group_by: ["org_name"], sort: [...sort], limit: 1 });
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
  assert.ok(output.layer === "cohort" && output.columns.people?.drill_source);
  assert.deepEqual(output.columns.people.drill_source.group_bindings, [
    { group_key: "org_name", output_key: "org_name" },
  ]);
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
  for (const [i, { key }] of result.reading.measures.entries()) {
    const { reading } = columnDefinition(result, key)!;
    assert.equal(reading.fp, direct.reading.fp);
    assert.deepEqual(reading.measures, [direct.reading.measures[i]]);
  }
  const filtered = compose([population], {
    group_by: ["org_name"],
    filters: [slice],
    sort: [...sort],
  });
  assert.deepEqual(
    (await run(filtered.unit, filtered)).columns.map((c) => c.key),
    direct.columns.map((c) => c.key),
  );

  const nested = compose([{ unit_id: outer.id }], { limit: 1 });
  const { pct } = (await run(nested.unit, nested)).reading.uses;
  assert.equal(pct?.unit_id, outer.id);
  assert.deepEqual(
    Object.values(pct!.reading.uses).map((u) => [u.key, u.unit_id]),
    [["ratio.share", share.id]],
  );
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
    result.reading.measures.map((m) => m.key),
    ["people", "votes"],
  );
});

test("limit alone takes the largest primary measure independently at each clock point", async () => {
  const points = ["2026-09", "2026-10", "2026-11"];
  const clock = { kind: "series", points } as const;
  const view = compose([{ ...population, as: "size" }], {
    group_by: ["org_name"],
    clock,
    sort: [],
    limit: 1,
  });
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
  for (const limit of [0, 10_001, 1.5])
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
  assert.equal(plain.parts[0]?.unit, fixed);
  for (const view of [plain, compose(refs, { limit: 1 }), compose(refs, { filters: [slice] })]) {
    const result = await run(view.unit, { params: view.params });
    assert.equal(result.columns.find((c) => c.key === "people")?.title, fixed.title);
    assert.equal(result.reading.measures[0]?.title, fixed.title);
  }
  for (const group_by of [[], ["job_level"], ["org_name", "job_level"]])
    assert.throws(() => compose(refs, { group_by }), /org_name/);
});

test("the explore guide opens one call at a time and names no package column", () => {
  const guide = buildExploreGuide();
  assert.match(guide, /unfold: \["<call 步骤 id>"\]/);
  assert.doesNotMatch(guide, /organization_name/);
});

test("an unknown presentation hint is dropped instead of failing the view", () => {
  const view = ViewSpecSchema.parse({
    id: "hinted",
    title: "概览",
    space: "personal",
    metrics: [population],
    presentation: {
      default_view: "table",
      plot: { kind: "rank", measure: "people" },
      sort_by: "people",
      sort_dir: "desc",
    },
  });
  assert.deepEqual(view.presentation, {
    default_view: "table",
    plot: { kind: "rank", measure: "people" },
  });
});

test("a view opens as it says, in a drawing where it only names a plot, else as its result asks", () => {
  assert.equal(openingView(), undefined);
  assert.equal(openingView({ default_view: "auto" }), undefined);
  assert.equal(openingView({ plot: { kind: "rank", measure: "people" } }), "chart");
  assert.equal(
    openingView({ default_view: "auto", plot: { kind: "rank", measure: "people" } }),
    "chart",
  );
  assert.equal(
    openingView({ default_view: "table", plot: { kind: "rank", measure: "people" } }),
    "table",
  );
});

test("overriding only presentation on an official view preserves its official space", () => {
  const official = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      id: "official_headcount",
      title: "官方在册人数",
      domain: "规模",
      space: "official",
      metrics: [population],
      presentation: { default_view: "table" },
    },
  });
  assert.equal(official.view_spec.space, "official");

  const redrawn = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      ...official.view_spec,
      id: "view_deadbeef",
      space: "personal",
      presentation: {
        plot: { kind: "series", layers: [{ measure: "people" }, { measure: "extra" }] },
      },
    },
    inherit: { source: official, sort: true, focus: false },
  });
  assert.equal(redrawn.view_spec.id, official.view_spec.id);
  assert.equal(redrawn.view_spec.space, "official");
  assert.deepEqual(redrawn.view_spec.presentation, {
    plot: { kind: "series", layers: [{ measure: "people" }, { measure: "extra" }] },
  });
});

test("inherited plot references are dropped when a referenced metric is removed or replaced under the same alias", () => {
  const base = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      id: "combo_view",
      title: "人数与答卷",
      space: "personal",
      metrics: [population, answers],
      presentation: {
        plot: {
          kind: "series",
          layers: [{ measure: "people" }, { measure: "responses" }],
        },
      },
    },
  });

  const filtered = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      ...base.view_spec,
      filters: [slice],
    },
    inherit: { source: base, sort: true, focus: true },
  });
  assert.deepEqual(filtered.view_spec.presentation, base.view_spec.presentation);

  const dropped = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      ...base.view_spec,
      metrics: [population],
    },
    inherit: { source: base, sort: true, focus: true },
  });
  assert.deepEqual(dropped.view_spec.presentation, { default_view: "table" });

  const singleBase = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      id: "single_rank",
      title: "人数排行",
      space: "personal",
      metrics: [population],
      presentation: { plot: { kind: "rank", measure: "people" } },
    },
  });
  const replaced = composeView({
    registry,
    catalog: fx.catalog,
    view: {
      ...singleBase.view_spec,
      metrics: [{ ...answers, as: "people" }],
    },
    inherit: { source: singleBase, sort: true, focus: true },
  });
  assert.deepEqual(replaced.view_spec.presentation, { default_view: "table" });
});

test("composeView grain resolution and cell values are strictly invariant to metric order", async () => {
  const local = registry.clone();
  const reg = (id: string, title: string, primary: string, params: unknown[], steps: unknown[]) =>
    local.register(
      compileHybridUnit({
        id,
        title,
        primary_measure: primary,
        status: "certified",
        space: "certified",
        params,
        steps,
      }),
    );

  const dyn = (
    id: string,
    title: string,
    key: string,
    defaultDims?: string[],
    fixedAxis?: string,
  ) =>
    reg(
      id,
      title,
      key,
      [
        {
          name: "dims",
          type: "dimensions",
          title: "分组",
          ...(defaultDims !== undefined && { default: defaultDims }),
        },
      ],
      [
        scan,
        {
          id: "agg",
          op: "aggregate",
          from: "raw",
          by: fixedAxis ? ["param(dims)", fixedAxis] : ["param(dims)"],
          measures: { [key]: { op: "count_distinct", column: "employee_id", title } },
        },
      ],
    );
  const fixed = (id: string, title: string, key: string, by: string[]) =>
    reg(
      id,
      title,
      key,
      [],
      [
        scan,
        {
          id: "agg",
          op: "aggregate",
          from: "raw",
          by,
          measures: { [key]: { op: "count_distinct", column: "employee_id", title } },
        },
      ],
    );

  const byOrg = dyn("ord_by_org", "按组织人数", "org_hc", ["org_name"]);
  const byLevel = dyn("ord_by_level", "按职级人数", "level_hc", ["job_level"]);
  const byOverall = dyn("ord_overall", "总体人数", "all_hc", []);
  const byOrgLevel = dyn("ord_org_level", "组织职级人数", "ol_hc", ["org_name", "job_level"]);
  const byLevelOrg = dyn("ord_level_org", "职级组织人数", "lo_hc", ["job_level", "org_name"]);
  const requiredDims = dyn("ord_req_dims", "必填分组人数", "req_hc", undefined);
  const fixedOrg = fixed("ord_fixed_org", "固定组织人数", "fix_org_hc", ["org_name"]);
  const fixedLevel = fixed("ord_fixed_level", "固定职级人数", "fix_lvl_hc", ["job_level"]);
  const fixedOrgLevel = fixed("ord_fixed_ol", "固定组织职级", "fix_ol_hc", [
    "org_name",
    "job_level",
  ]);
  const fixedLevelOrg = fixed("ord_fixed_lo", "固定职级组织", "fix_lo_hc", [
    "job_level",
    "org_name",
  ]);
  const levelShare = reg(
    "ord_level_share",
    "职级占比",
    "level_share",
    [{ name: "dims", type: "dimensions", title: "分组", default: ["org_name"] }],
    [
      scan,
      {
        id: "num",
        op: "aggregate",
        from: "raw",
        by: ["param(dims)", "job_level"],
        measures: { members: { op: "count_distinct", column: "employee_id", title: "职级人数" } },
      },
      {
        id: "den",
        op: "aggregate",
        from: "raw",
        by: ["param(dims)"],
        measures: { total: { op: "count_distinct", column: "employee_id", title: "总人数" } },
      },
      { id: "joined", op: "left_join", left: "num", right: "den", on: ["param(dims)"] },
      {
        id: "calc",
        op: "derive",
        from: "joined",
        cols: {
          level_share: {
            expr: "safe_div(members, total)",
            title: "职级占比",
            value_unit: "percent",
          },
        },
      },
      { id: "out", op: "select", from: "calc", cols: ["param(dims)", "job_level", "level_share"] },
    ],
  );
  const levelCount = dyn("ord_level_count", "各职级人数", "lvl_cnt", ["org_name"], "job_level");

  const composeLocal = (ids: string[], options: Partial<ViewSpec> = {}) =>
    composeView({
      registry: local,
      catalog: fx.catalog,
      view: {
        id: "symmetry",
        title: "对称性校验",
        space: "personal",
        metrics: ids.map((unit_id) => ({ unit_id })),
        ...options,
      },
    });

  /** Normalizes rows as a map from dimension tuple to cell map so measure column order does not matter. */
  async function executeTable(ids: string[], options: Partial<ViewSpec> = {}) {
    const view = composeLocal(ids, options);
    const res = await executeUnit({
      ...ctx,
      registry: local,
      unit: view.unit,
      params: view.params,
    });
    if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
    const dims = res.result.columns.filter((c) => c.role === "dimension").map((c) => c.key);
    const rows = plain(res.result.rows)
      .map((row) => ({
        key: JSON.stringify(dims.map((d) => row[d])),
        cells: Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))),
      }))
      .sort((a, b) => a.key.localeCompare(b.key));
    return { view, dims, rows };
  }

  for (const pair of [
    [byOrg.id, byLevel.id],
    [byOrg.id, byOverall.id],
    [byOrg.id, requiredDims.id],
    [byOrgLevel.id, byLevelOrg.id],
  ]) {
    const ab = await executeTable(pair);
    const ba = await executeTable(pair.toReversed());
    assert.deepEqual(ab.dims, []);
    assert.deepEqual(ba.dims, []);
    assert.equal(ab.rows.length, 1);
    assert.deepEqual(ab.rows, ba.rows);
  }
  for (const other of [byOrg, byLevel]) {
    const ab = await executeTable([levelShare.id, other.id]);
    const ba = await executeTable([other.id, levelShare.id]);
    assert.deepEqual(ab.dims, ["job_level"]);
    assert.deepEqual(ab.rows, ba.rows);
  }

  for (const group_by of [[], ["org_name"], ["org_name", "job_level"]]) {
    const ab = await executeTable([byOrg.id, byLevel.id], { group_by });
    const ba = await executeTable([byLevel.id, byOrg.id], { group_by });
    assert.deepEqual(ab.dims, ba.dims);
    assert.deepEqual(ab.rows, ba.rows);
    assert.deepEqual(ab.view.view_spec.group_by, ba.view.view_spec.group_by);
  }

  // 2. Pure fixed + dynamic: dynamic aligns to the fixed metric regardless of position.
  for (const pair of [
    [fixedOrg.id, byLevel.id],
    [fixedOrg.id, byOverall.id],
    [fixedOrg.id, requiredDims.id],
  ]) {
    const ab = await executeTable(pair);
    const ba = await executeTable(pair.toReversed());
    assert.deepEqual(ab.dims, ["org_name"]);
    assert.deepEqual(ba.dims, ["org_name"]);
    assert.deepEqual(ab.rows, ba.rows);
    assert.deepEqual(ab.view.view_spec.group_by, ["org_name"]);
    assert.deepEqual(ba.view.view_spec.group_by, ["org_name"]);
  }

  // Multiple dynamic metrics with conflicting defaults + one pure fixed metric: all permutations align.
  const perms = [
    [fixedOrg.id, byLevel.id, byOverall.id],
    [byLevel.id, fixedOrg.id, byOverall.id],
    [byOverall.id, byLevel.id, fixedOrg.id],
  ];
  const baseline = await executeTable(perms[0]!);
  for (const perm of perms.slice(1)) {
    const current = await executeTable(perm);
    assert.deepEqual(current.dims, baseline.dims);
    assert.deepEqual(current.rows, baseline.rows);
  }

  // 3. Conflicting pure fixed metrics reject symmetrically.
  for (const pair of [
    [fixedOrg.id, fixedLevel.id],
    [fixedLevel.id, fixedOrg.id],
  ])
    assert.throws(() => composeLocal(pair), /PARAM_INVALID/);

  const pinned = await executeTable([fixedOrgLevel.id, fixedLevelOrg.id]);
  const reversed = await executeTable([fixedLevelOrg.id, fixedOrgLevel.id]);
  assert.deepEqual(pinned.dims, ["job_level", "org_name"]);
  assert.deepEqual(pinned.rows, reversed.rows);

  const shareA = await executeTable([levelShare.id, levelCount.id]);
  const shareB = await executeTable([levelCount.id, levelShare.id]);
  assert.deepEqual(shareA.dims, ["job_level"]);
  assert.deepEqual(shareB.dims, ["job_level"]);
  assert.deepEqual(shareA.view.view_spec.group_by, []);
  assert.deepEqual(shareB.view.view_spec.group_by, []);
  assert.deepEqual(shareA.rows, shareB.rows);

  for (const pair of [
    [levelShare.id, byOrg.id],
    [byOrg.id, levelShare.id],
  ])
    assert.throws(() => composeLocal(pair, { group_by: ["org_name"] }), /PARAM_INVALID/);

  const alignedA = await executeTable([levelShare.id, byOrg.id], {
    group_by: ["org_name", "job_level"],
  });
  const alignedB = await executeTable([byOrg.id, levelShare.id], {
    group_by: ["org_name", "job_level"],
  });
  assert.deepEqual(alignedA.dims, alignedB.dims);
  assert.deepEqual(alignedA.rows, alignedB.rows);
});

test("P0-2: latest and trailing observation clocks are order-independent for non-exact sources and same-date ties", async () => {
  const conn = await fx.instance.connect();
  try {
    await conn.run(`
      CREATE OR REPLACE TABLE wave_survey_a AS
      SELECT 'r' || i AS response_id, DATE '2026-05-01' AS wave_date, 'Org A' AS org_name, 70.0 AS score
      FROM range(1, 7) t(i)
    `);
    await conn.run(`
      CREATE OR REPLACE TABLE wave_survey_b AS
      SELECT 'r1_' || i AS response_id, DATE '2026-05-01' AS wave_date, 'Org A' AS org_name, 20.0 AS score
      FROM range(1, 7) t(i)
      UNION ALL
      SELECT 'r2_' || i AS response_id, DATE '2026-11-01' AS wave_date, 'Org A' AS org_name, 90.0 AS score
      FROM range(1, 7) t(i)
    `);
  } finally {
    conn.closeSync();
  }
  const surveySpec = (id: string, title: string, table_ref: string) => ({
    id,
    title,
    table_ref,
    role: "anonymous_survey" as const,
    privacy_tier: "strict_anonymous" as const,
    time_column: "wave_date",
    time_grain: "wave" as const,
    k_anonymity: 5,
    safe_slice_dimensions: ["org_name"],
    org_scope: { org_column: "org_name", context_label: "按受访组织" },
    columns: {
      response_id: {
        scalar: "string" as const,
        title: "答卷",
        identity: { entity: "survey_response", class: "anonymous_key" as const },
      },
      wave_date: { scalar: "date" as const, title: "波次" },
      org_name: { scalar: "string" as const, title: "组织" },
      score: { scalar: "number" as const, title: "评分", quantity: "attribute" as const },
    },
  });
  const dualCatalog = defineCatalog({
    sources: {
      ...fx.catalog.sources,
      wave_a_src: surveySpec("wave_a_src", "A 问卷", "wave_survey_a"),
      wave_b_src: surveySpec("wave_b_src", "B 问卷", "wave_survey_b"),
    },
  });
  const dualManifest = {
    vintage: "2026-11-dual",
    published_at: "2026-11-30T00:00:00Z",
    watermarks: {
      ...fx.manifest.watermarks,
      wave_a_src: "2026-05-01",
      wave_b_src: "2026-11-01",
      staff_snapshot: "2026-11",
      terminations: "2026-11-30",
    },
  };
  const local = new UnitRegistry();
  const makeWave = (id: string, title: string, source: string, measure: string) =>
    local.register(
      compileHybridUnit({
        id,
        title,
        primary_measure: measure,
        space: "certified",
        status: "certified",
        params: [{ name: "dims", type: "dimensions", title: "分组", default: ["org_name"] }],
        steps: [
          {
            id: "s",
            op: "survey_summarize",
            source,
            time: "latest_on_or_before(clock)",
            by: ["param(dims)"],
            measures: { [measure]: { op: "avg", column: "score", title } },
          },
        ],
      }),
    );
  const waveA = makeWave("wave_a", "A 问卷均分", "wave_a_src", "score_a");
  const waveB = makeWave("wave_b", "B 问卷均分", "wave_b_src", "score_b");

  const runPair = async (ids: [string, string]) => {
    const view = composeView({
      catalog: dualCatalog,
      registry: local,
      viewer: VIEWERS.all,
      manifest: dualManifest,
      view: {
        id: `view_${ids.join("_")}`,
        title: "双问卷",
        space: "personal",
        metrics: ids.map((unit_id) => ({ unit_id })),
        clock: { kind: "latest" },
      },
    });
    const trailing = resolveArtifactClock(
      { mode: "relative", spec: { kind: "trailing", count: 3, unit: "month" } },
      view.unit,
      local,
      dualManifest,
    );
    const res = await executeUnit({
      instance: fx.instance,
      catalog: dualCatalog,
      registry: local,
      viewer: VIEWERS.all,
      manifest: dualManifest,
      unit: view.unit,
      params: view.params,
      clock: { kind: "latest" },
    });
    assert.ok(res.ok, JSON.stringify(!res.ok && res.diagnostics));
    return {
      clockPoints: res.result.meta.clock_points,
      trailing,
      rows: plain(res.result.rows),
    };
  };

  const ab = await runPair([waveA.id, waveB.id]);
  const ba = await runPair([waveB.id, waveA.id]);
  assert.deepEqual(ab.clockPoints, ["2026-11-01"]);
  assert.deepEqual(ba.clockPoints, ["2026-11-01"]);
  assert.deepEqual(ab.trailing, ba.trailing);
  assert.equal(ab.rows[0]?.score_a, 70);
  assert.equal(ab.rows[0]?.score_b, 90);
  assert.equal(ba.rows[0]?.score_a, 70);
  assert.equal(ba.rows[0]?.score_b, 90);
  assert.deepEqual(
    resolveUnitsClock([waveA, waveB], local, dualManifest, { kind: "latest" }),
    resolveUnitsClock([waveB, waveA], local, dualManifest, { kind: "latest" }),
  );

  // Same-date differing-granularity watermarks ("2026-11" vs "2026-11-30") tie-break symmetrically.
  const monthMetric = local.register(
    compileHybridUnit({
      id: "exact_month_m",
      title: "月度人数",
      primary_measure: "hc",
      space: "certified",
      status: "certified",
      params: [{ name: "dims", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["param(dims)"],
          measures: { hc: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    }),
  );
  const dayMetric = local.register(
    compileHybridUnit({
      id: "exact_day_m",
      title: "日度离职",
      primary_measure: "lv",
      space: "certified",
      status: "certified",
      params: [{ name: "dims", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [
        {
          id: "s",
          op: "scan",
          source: "terminations",
          time: "during(start_of_month(clock), clock)",
        },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["param(dims)"],
          measures: { lv: { op: "count_distinct", column: "employee_id", title: "离职" } },
        },
      ],
    }),
  );
  const checkTie = (ids: [string, string]) => {
    const view = composeView({
      catalog: dualCatalog,
      registry: local,
      viewer: VIEWERS.all,
      manifest: dualManifest,
      view: {
        id: `tie_${ids.join("_")}`,
        title: "同日粒度消歧",
        space: "personal",
        metrics: ids.map((unit_id) => ({ unit_id })),
        clock: { kind: "latest" },
      },
    });
    const checked = typeCheck({
      catalog: dualCatalog,
      registry: local,
      viewer: VIEWERS.all,
      manifest: dualManifest,
      unit: view.unit,
      params: view.params,
      clock: { kind: "latest" },
      require_aggregated: true,
    });
    assert.ok(checked.ok, JSON.stringify(!checked.ok && checked.diagnostics));
    return checked.checked.clock.points.map((p) => p.label);
  };
  const tieAB = checkTie([monthMetric.id, dayMetric.id]);
  const tieBA = checkTie([dayMetric.id, monthMetric.id]);
  assert.deepEqual(tieAB, ["2026-11-30"]);
  assert.deepEqual(tieBA, tieAB);
  assert.deepEqual(
    resolveUnitsClock([monthMetric, dayMetric], local, dualManifest, { kind: "latest" }),
    resolveUnitsClock([dayMetric, monthMetric], local, dualManifest, { kind: "latest" }),
  );
});

test("P1-2: multi-metric views with limit and no sort reject symmetrically with ask_user instead of choosing measures[0]", async () => {
  const local = new UnitRegistry();
  const makeMetric = (id: string, title: string, measure: string, expr: string) =>
    local.register(
      compileHybridUnit({
        id,
        title,
        primary_measure: measure,
        space: "certified",
        status: "certified",
        params: [{ name: "dims", type: "dimensions", title: "分组", default: ["org_name"] }],
        steps: [
          { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
          { id: "f", op: "filter", from: "s", where: expr },
          {
            id: "a",
            op: "aggregate",
            from: "f",
            by: ["param(dims)"],
            measures: { [measure]: { op: "count_distinct", column: "employee_id", title } },
          },
        ],
      }),
    );
  const mA = makeMetric("rank_a", "指标 A", "metric_a", "perf_rating = 'A'");
  const mB = makeMetric("rank_b", "指标 B", "metric_b", "job_level = 'P5'");

  for (const ids of [
    [mA.id, mB.id],
    [mB.id, mA.id],
  ]) {
    let caught: unknown;
    try {
      composeView({
        catalog: fx.catalog,
        registry: local,
        viewer: VIEWERS.all,
        manifest: fx.manifest,
        view: {
          id: `unranked_${ids.join("_")}`,
          title: "多指标无排序限行",
          space: "personal",
          metrics: ids.map((unit_id) => ({ unit_id })),
          group_by: ["org_name"],
          limit: 1,
        },
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error && "diagnostics" in caught);
    const diag = (
      caught as {
        diagnostics: {
          code: string;
          disposition?: string;
          ranking?: { limit: number; removed: string[]; options: { key: string }[] };
        }[];
      }
    ).diagnostics[0]!;
    assert.equal(diag.code, "PARAM_INVALID");
    assert.equal(diag.disposition, "ask_user");
    assert.equal(diag.ranking?.limit, 1);
    assert.deepEqual(diag.ranking?.options.map((o) => o.key).toSorted(), [
      "metric_a",
      "metric_b",
      "org_name",
    ]);
  }

  // Explicit sort resolves identically in either order.
  const execOrdered = async (ids: [string, string]) => {
    const view = composeView({
      catalog: fx.catalog,
      registry: local,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
      view: {
        id: `ranked_${ids.join("_")}`,
        title: "多指标显式排序",
        space: "personal",
        metrics: ids.map((unit_id) => ({ unit_id })),
        group_by: ["org_name"],
        sort: [{ column: "metric_a", direction: "desc" }],
        limit: 1,
      },
    });
    const res = await executeUnit({
      ...ctx,
      registry: local,
      unit: view.unit,
      params: view.params,
    });
    assert.ok(res.ok, JSON.stringify(!res.ok && res.diagnostics));
    return plain(res.result.rows);
  };
  assert.deepEqual(await execOrdered([mA.id, mB.id]), await execOrdered([mB.id, mA.id]));
});
