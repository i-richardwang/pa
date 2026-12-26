import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { buildDefinition } from "../src/engine/definition.ts";
import { diffDefinitions } from "../src/engine/diff.ts";
import { logicDigest, unitIdentity } from "../src/engine/digest.ts";
import {
  type FigureCheckSpec,
  FigureCheckSpecSchema,
  verifyFigures,
} from "../src/engine/figure_check.ts";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import type { AnalysisUnit, Expr, GraphNode, LeafMeasure, MeasureSpec } from "../src/engine/ir.ts";
import { certify, unfold, UnitRegistry } from "../src/engine/lifecycle.ts";
import { checkDefinition, typeCheck } from "../src/engine/type_checker.ts";
import { DefinitionDiffSchema, type DefinitionDiff } from "../src/protocol/diff.ts";
import { formatExactValue, unitLabel } from "../src/protocol/format.ts";
import type { CanonicalHybridStep } from "../src/protocol/hybrid_shape.ts";
import {
  aggregateText,
  DefinitionSchema,
  degenerateTerms,
  formatRowStep,
  isTautologyFormula,
  resolveLeafLabels,
  termText,
  type Definition,
} from "../src/protocol/reading.ts";
import { KernelError } from "../src/protocol/types.ts";
import { checkDemo, demo } from "./demo.ts";
import { buildFixture, promotedRetentionDraft, VIEWERS } from "./fixture.ts";

const { registry, catalog } = demo;
const official = (id: string) => registry.resolve(id)!;
function define(unit: AnalysisUnit) {
  const result = checkDefinition({ ...demo, unit });
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result.checked;
}
/** The definition as whoever receives it reads it. */
function definitionOf(unit: AnalysisUnit): Definition {
  const sent = JSON.parse(JSON.stringify(buildDefinition(define(unit))));
  assert.deepEqual(DefinitionSchema.parse(sent), sent, unit.id);
  return sent;
}
const identityOf = (unit: AnalysisUnit) => unitIdentity(define(unit));
const recipe = (steps: object[], extra: object = {}) =>
  compileHybridUnit({ id: "probe", title: "探查", steps, ...extra });

/** `unit` with node `id` rewritten by `change`. */
const edited = <Op extends GraphNode["op"]>(
  unit: AnalysisUnit,
  id: string,
  op: Op,
  change: (node: Extract<GraphNode, { op: Op }>) => void,
): AnalysisUnit => ({
  ...unit,
  nodes: unit.nodes.map((node) => {
    if (node.id !== id) return node;
    assert.equal(node.op, op);
    const copy = structuredClone(node) as Extract<GraphNode, { op: Op }>;
    change(copy);
    return copy;
  }),
});
/** `unit` with node `id` taken out, its readers reading what it read. */
function without(unit: AnalysisUnit, id: string): AnalysisUnit {
  const gone = unit.nodes.find((n) => n.id === id)!;
  const input = gone.op === "join" ? gone.left : (gone as { input: string }).input;
  const nodes = unit.nodes.filter((n) => n.id !== id);
  const rewired = JSON.parse(JSON.stringify(nodes), (key, value) =>
    ["input", "left", "right"].includes(key) && value === id ? input : value,
  );
  return { ...unit, nodes: rewired, output: unit.output === id ? input : unit.output };
}

const staff = { id: "staff", op: "scan", source: "employee_snapshot", time: "at(clock)" };
const people = { op: "count_distinct", column: "employee_id", title: "人数" };

describe("1 · a definition leaves its parameters open", () => {
  test("every demo metric is sound before any parameter has a value", () => {
    assert.equal(demo.units.length, 31);
    for (const unit of demo.units) {
      const { params } = define(unit);
      for (const p of unit.params) {
        const expected = p.type === "dimensions" ? [] : p.default;
        assert.deepEqual(params[p.name], expected, `${unit.id}.${p.name}`);
      }
    }
  });

  test("legacy grouping defaults are validated without binding them to the definition", () => {
    const unit = structuredClone(official("avg_age"));
    const grouping = unit.params.find((p) => p.type === "dimensions")!;
    grouping.default = ["job_level_band"];
    assert.deepEqual(define(unit).params[grouping.name], []);
    grouping.default = ["job_level_band", "job_level_band"];
    assert.throws(() => define(unit), /PARAM_INVALID/);
  });

  test("every measure says what kind of number it is and published rates retain their formatting", () => {
    for (const unit of demo.units) {
      const columns = define(unit).output_columns;
      for (const { key, quantity } of definitionOf(unit).measures)
        assert.equal(quantity, columns.find((c) => c.key === key)?.quantity, `${unit.id}.${key}`);
    }
    const [measure] = definitionOf(official("ytd_voluntary_turnover_rate")).measures;
    assert.equal(measure!.quantity, "rate");
    for (const [value, decimals, text] of [
      [0.032, 3, "3.2%"],
      [0.032, 4, "3.20%"],
      [0.03, 2, "3%"],
      [0.042137051, undefined, "4.2137051%"],
      [-0.5, undefined, "−50%"],
    ] as const)
      assert.equal(formatExactValue(value, measure!, decimals), text);
    assert.equal(formatExactValue(1234567.891, {}), "1,234,567.891");
    assert.equal(formatExactValue(2000, { quantity: "stock" }, 2), "2,000.00");
  });

  test("units belong to numbers, copies retain them and products require a result unit", () => {
    const person = { symbol: "人" };
    const counts = {
      id: "counts",
      op: "aggregate",
      from: "staff",
      by: ["organization_name"],
      measures: { n: { ...people, value_unit: person } },
    };
    const base = (cols: object) =>
      recipe([staff, counts, { id: "calc", op: "derive", from: "counts", cols }]);
    for (const value_unit of [
      { symbol: " " },
      { symbol: "%" },
      { symbol: "人", scale: 100 },
      { symbol: "人", other: 1 },
      "rate",
    ])
      assert.throws(() => base({ x: { expr: "n / 2", value_unit } }), KernelError);
    for (const expr of ["n > 0", "organization_name"])
      assert.throws(() => define(base({ x: { expr, value_unit: person } })), /TYPE_MISMATCH/);
    assert.throws(() => define(base({ x: { expr: "n", value_unit: "percent" } })), /TYPE_MISMATCH/);
    for (const expr of ["n * 2", "2 * n", "n / 2", "unsafe_div(1, n)", "coalesce(n * 2 / n, 0)"])
      assert.throws(() => define(base({ x: expr })), /value_unit/, expr);
    const declared = base({
      copy: "n",
      doubled: { expr: "n * 2", value_unit: person },
      share: { expr: "coalesce(n * 2 / (n + 1), 0)", value_unit: "percent" },
    });
    assert.deepEqual(compileHybridUnit(formatHybridUnit(declared)), declared);
    assert.deepEqual(
      definitionOf(declared).measures.map((c) => [c.key, c.value_unit]),
      [
        ["n", person],
        ["copy", person],
        ["doubled", person],
        ["share", "percent"],
      ],
    );
    assert.throws(
      () =>
        define(
          recipe([
            ...formatHybridUnit(declared).steps,
            {
              id: "totals",
              op: "aggregate",
              from: "calc",
              by: [],
              measures: { x: { op: "sum", column: "share" } },
            },
          ]),
        ),
      /ADDITIVITY_VIOLATION/,
    );
  });

  test("sums, differences and alternatives retain the raw unit independently of rate additivity", () => {
    const each = { symbol: "条/人" };
    const steps = [
      staff,
      {
        id: "counts",
        op: "aggregate",
        from: "staff",
        by: [],
        measures: {
          n: people,
          entries: { op: "count", value_unit: { symbol: "条" } },
        },
      },
      {
        id: "average",
        op: "derive",
        from: "counts",
        cols: {
          per_person: { expr: "entries / n", value_unit: each },
          scaled: { expr: "entries / n", value_unit: { ...each, scale: "万" } },
        },
      },
    ];
    const calculated = (cols: object) =>
      recipe([...steps, { id: "calc", op: "derive", from: "average", cols }], {
        params: [{ name: "threshold", title: "阈值", type: "number" }],
      });
    const cols = {
      fallback: "coalesce(per_person, 0)",
      adjusted: "per_person + 0",
      difference: "per_person - scaled",
      selected: "case when entries > param(threshold) then per_person else null end",
      optional: "coalesce(param(threshold), per_person)",
      rescaled: { expr: "scaled + per_person", value_unit: each },
    };
    const measures = definitionOf(calculated(cols)).measures;
    for (const key of Object.keys(cols)) {
      const measure = measures.find((m) => m.key === key)!;
      assert.equal(measure.quantity, "rate", key);
      assert.deepEqual(measure.value_unit, each);
      assert.equal(formatExactValue(9000, measure), "9,000");
    }
    for (const expr of [
      "per_person - entries",
      "n - per_person",
      "entries + n",
      "coalesce(per_person, n)",
      "case when n > 0 then per_person else entries end",
      "coalesce(entries - n, 0) / n",
      "entries / n + per_person",
    ])
      for (const value_unit of [undefined, each])
        assert.throws(() => define(calculated({ x: { expr, value_unit } })), /TYPE_MISMATCH/, expr);
    assert.throws(
      () => define(calculated({ x: { expr: "per_person + 0", value_unit: "percent" } })),
      /TYPE_MISMATCH/,
    );
    for (const where of [
      "entries > n",
      "entries = per_person",
      "entries IN (0, n)",
      "entries / n > 0",
    ])
      assert.throws(
        () => define(recipe([...steps, { id: "kept", op: "filter", from: "average", where }])),
        /TYPE_MISMATCH/,
        where,
      );
  });

  test("safe_ratio validates each component, including units inherited by nested aggregates", () => {
    const person = { symbol: "人" };
    const sum = { op: "sum", column: "n" };
    const ratio = { op: "safe_ratio", numerator: sum, denominator: { op: "count", column: "n" } };
    const summarize = (measure: object) =>
      recipe([
        staff,
        {
          id: "counts",
          op: "aggregate",
          from: "staff",
          by: ["organization_name"],
          measures: { n: { ...people, value_unit: person } },
        },
        { id: "totals", op: "aggregate", from: "counts", by: [], measures: { avg: measure } },
      ]);
    const declared = { ...ratio, value_unit: { symbol: "人/组" } };
    const reading = definitionOf(summarize(declared));
    assert.deepEqual(reading.measures[0]!.value_unit, declared.value_unit);
    assert.deepEqual(reading.figures["totals.avg.numerator"]!.value_unit, person);
    assert.equal(reading.figures["totals.avg.denominator"]!.value_unit, undefined);
    for (const measure of [
      ratio,
      { ...declared, numerator: ratio },
      { ...declared, numerator: { ...sum, value_unit: "percent" } },
      { ...ratio, numerator: { op: "count", value_unit: person } },
    ])
      assert.throws(() => define(summarize(measure)), /TYPE_MISMATCH/);
  });

  test("a survey aggregate inherits the unit of its answer conversion", () => {
    const responses = { symbol: "份" };
    const survey = edited(
      official("q12_q01_favorability"),
      "q12_summary",
      "survey_summarize",
      (node) => {
        node.answer_derive!.q01_top2!.value_unit = responses;
        const rate = node.measures.q01_favorability!;
        assert.equal(rate.op, "safe_ratio");
        rate.numerator = { op: "sum", column: "q01_top2", title: rate.numerator.title };
        rate.value_unit = "percent";
      },
    );
    const reading = definitionOf(survey);
    assert.equal(reading.measures[0]!.value_unit, "percent");
    assert.deepEqual(
      reading.figures["q12_summary.q01_favorability.numerator"]!.value_unit,
      responses,
    );
  });

  test("unions combine only the same raw unit and a window count never inherits the input unit", () => {
    const person = { symbol: "人" };
    const counts = (id: string, value_unit?: object) => ({
      id,
      op: "aggregate",
      from: "staff",
      by: ["organization_name"],
      measures: { n: { ...people, value_unit } },
    });
    const merged = (unit?: object) =>
      recipe([
        staff,
        counts("a", person),
        counts("b", unit),
        { id: "both", op: "union", mode: "all", inputs: ["a", "b"] },
        {
          id: "each",
          op: "window",
          from: "both",
          by: [],
          order: [],
          functions: {
            total: { fn: "sum", column: "n" },
            groups: { fn: "count", column: "n" },
            average: { fn: "avg", column: "n", value_unit: { symbol: "人", scale: "万" } },
          },
        },
      ]);
    for (const unit of [undefined, { symbol: "件" }])
      assert.throws(() => define(merged(unit)), /TYPE_MISMATCH/);
    assert.deepEqual(definitionOf(merged({ symbol: "人", scale: "亿" })).measures.map(unitLabel), [
      "人",
      "人",
      "",
      "万人",
    ]);
  });

  const required = (type: string, where: string, title = "取值") =>
    recipe(
      [
        staff,
        { id: "kept", op: "filter", from: "staff", where },
        { id: "sum", op: "aggregate", from: "kept", by: [], measures: { n: people } },
      ],
      { params: [{ name: "p", type, title }] },
    );
  const wordsOf = (unit: AnalysisUnit) => {
    const definition = definitionOf(unit);
    const [, step] = definition.rows.kept!.steps;
    return formatRowStep(step!, { labels: {} });
  };

  test("a required parameter stays a symbol, whatever its type", () => {
    for (const [type, where, words] of [
      ["string", "job_level_band = param(p)", "职级 = 〈取值〉"],
      ["string", "job_level_band >= param(p)", "职级 ≥ 〈取值〉"],
      ["string_list", "job_level_band IN (param(p))", "职级 ∈ 〈取值〉"],
      ["number", "age > param(p)", "年龄 > 〈取值〉"],
      ["month", "period_month >= param(p)", "快照月份 ≥ 〈取值〉"],
    ] as const)
      assert.equal(wordsOf(required(type, where)), `仅保留 ${words}`);

    const [, step] = definitionOf(required("number", "age > param(p)", "最低年龄")).rows.kept!
      .steps;
    assert.ok(step?.r === "filter" && step.where.t === "op");
    assert.partialDeepStrictEqual(step.where.args[1], { t: "param", name: "p", title: "最低年龄" });
  });

  test("a run binds every parameter and holds its value to the same rules", () => {
    const unit = required("string", "job_level_band = param(p)");
    const codes = (params?: Record<string, unknown>) => {
      const result = typeCheck({ ...demo, unit, params });
      return result.ok ? [] : result.diagnostics.map((d) => d.code);
    };
    assert.deepEqual(codes(), ["PARAM_INVALID"]);
    assert.deepEqual(codes({ p: "超高级" }), ["DOMAIN_VIOLATION"]);
    assert.deepEqual(codes({ p: "高级" }), []);
  });

  test("events read by an open year are as sound as those of a known one", () => {
    let opened = 0;
    for (const unit of demo.units) {
      const params = unit.params.map(({ default: value, ...p }) =>
        p.type === "dimensions" ? { ...p, default: value } : p,
      );
      if (!unit.params.some((p) => p.type === "year")) continue;
      opened++;
      const definition = definitionOf({ ...unit, params });
      assert.equal(definition.fp, definitionOf(unit).fp, unit.id);
      const reads = Object.values(definition.rows).flatMap((r) => r.steps);
      assert.ok(
        reads.some((s) => s.r === "read" && s.time_label.includes("〈")),
        unit.id,
      );
    }
    assert.ok(opened >= 3, `${opened} metrics read a year`);
  });
});

/** Every leaf measure of `m`, those of a ratio included. */
const leavesOf = (m: MeasureSpec): LeafMeasure[] =>
  m.op === "safe_ratio" ? [...leavesOf(m.numerator), ...leavesOf(m.denominator)] : [m];

/** Edits to one calculation field of `node`, each applied to a copy of its own. */
function* mutations(node: GraphNode): Generator<[string, GraphNode]> {
  const change = <T extends GraphNode>(of: T, apply: (copy: T) => void): GraphNode => {
    const copy = structuredClone(of);
    apply(copy);
    return copy;
  };
  if (node.op === "join")
    for (const join_type of ["left", "full", "inner", "semi", "anti"] as const)
      if (join_type !== node.join_type)
        yield [`${node.join_type} → ${join_type}`, change(node, (n) => (n.join_type = join_type))];
  if (node.op === "aggregate" || node.op === "survey_summarize")
    for (const [key, m] of Object.entries(node.measures))
      for (const [i, leaf] of leavesOf(m).entries()) {
        const at = (n: typeof node) => leavesOf(n.measures[key]!)[i]!;
        if (leaf.where) yield [`${key} where`, change(node, (n) => delete at(n).where)];
        const op = { count_distinct: "count", sum: "max", avg: "min", count: undefined }[
          leaf.op as "sum"
        ];
        if (op) yield [`${key} ${op}`, change(node, (n) => ((at(n) as { op: string }).op = op))];
      }
  if (node.op === "derive")
    for (const [key, { expr }] of Object.entries(node.columns)) {
      const inner = strippedOf(expr);
      if (inner) yield [`${key} coalesce`, change(node, (n) => (n.columns[key]!.expr = inner))];
      const more: Expr = { kind: "coalesce", args: [expr, expr] };
      yield [`${key} wrapped`, change(node, (n) => (n.columns[key]!.expr = more))];
    }
  if (node.op === "dedupe")
    yield ["keep", change(node, (n) => (n.keep = n.keep === "first" ? "last" : "first"))];
  if ("horizon_guard" in node && node.horizon_guard)
    yield ["horizon", change(node, (n) => (n.horizon_guard = { ...n.horizon_guard!, amount: 1 }))];
}
/** `expr` with its first `coalesce` replaced by the value it guards. */
function strippedOf(expr: Expr): Expr | undefined {
  let done = false;
  const copy = JSON.parse(JSON.stringify(expr), (_, value) => {
    if (done || value?.kind !== "coalesce") return value;
    done = true;
    return value.args[0];
  }) as Expr;
  return done ? copy : undefined;
}

/** Every copy of `value` that differs from it in one scalar, with the path to it. */
function* variants(value: unknown, path: string[] = []): Generator<[string[], unknown]> {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries())
      for (const [at, v] of variants(item, [...path, String(i)])) yield [at, value.with(i, v)];
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value))
      for (const [at, v] of variants(item, [...path, key])) yield [at, { ...value, [key]: v }];
  } else if (typeof value === "string") yield [path, `${value}_x`];
  else if (typeof value === "number") yield [path, value + 1];
  else if (typeof value === "boolean") yield [path, !value];
}

function diff(base: AnalysisUnit, head: AnalysisUnit): DefinitionDiff {
  const result = diffDefinitions(define(base), define(head), registry);
  const sent = JSON.parse(JSON.stringify(result));
  assert.deepEqual(DefinitionDiffSchema.parse(sent), sent);
  return sent;
}

describe("2 · one identity", () => {
  test("the base unit changes the meaning of a number while the scale changes only its display", () => {
    const counted = (value_unit?: object) =>
      recipe([
        staff,
        {
          id: "count",
          op: "aggregate",
          from: "staff",
          by: [],
          measures: { n: { ...people, value_unit } },
        },
      ]);
    const raw = counted({ symbol: "人" });
    const scaled = counted({ symbol: "人", scale: "万" });
    assert.equal(diff(raw, scaled).equivalence, "wording");
    assert.equal(logicDigest(raw, registry, catalog), logicDigest(scaled, registry, catalog));
    const other = counted({ symbol: "次" });
    assert.notEqual(logicDigest(other, registry, catalog), logicDigest(scaled, registry, catalog));
    for (const base of [counted(), other]) {
      const result = diff(base, raw);
      assert.equal(result.equivalence, "calculation");
      assert.deepEqual(changesOf(result), [
        ["value_unit", base === other ? "次" : undefined, "人"],
      ]);
    }
  });
  test("a call and the steps it stands for are the same calculation", () => {
    for (const unit of demo.units) {
      const flat = unfold(unit, registry);
      assert.ok(flat.nodes.every((n) => n.op !== "call"));
      const [kept, opened] = [definitionOf(unit), definitionOf(flat)];
      assert.equal(opened.fp, kept.fp, unit.id);
      assert.deepEqual(identityOf(flat), identityOf(unit), unit.id);
      assert.equal(kept.fp, identityOf(unit).calculation, unit.id);
      assert.deepEqual(
        opened.measures.map((m) => m.formula.fp),
        kept.measures.map((m) => m.formula.fp),
        unit.id,
      );
      assert.equal(diff(unit, flat).equivalence, "identical", unit.id);
    }
  });

  test("a use carries the fingerprint of the measure it calls", () => {
    const { uses } = definitionOf(official("ytd_voluntary_turnover_rate"));
    assert.equal(Object.keys(uses).length, 2);
    for (const use of Object.values(uses)) {
      const own = definitionOf(official(use.unit_id));
      assert.equal(use.reading.measures[0]!.formula.fp, own.measures[0]!.formula.fp);
      assert.deepEqual(Object.keys(use.reading.rows), Object.keys(own.rows));
    }
  });

  test("step ids, labels, titles and the order steps are written in say nothing", () => {
    for (const unit of demo.units.map(draftOf)) {
      const { steps, output, ...rest } = formatHybridUnit(unit);
      const ids = new Map(steps.map(({ id }, i) => [id, `renamed_${i}`]));
      const text = JSON.stringify({ steps: steps.toReversed(), output }, (key, value) => {
        if (["label", "title"].includes(key)) return undefined;
        const ref = ["id", "from", "left", "right", "output"].includes(key) || /^\d+$/.test(key);
        return (ref && ids.get(value)) || value;
      });
      const reworded = compileHybridUnit({ ...rest, ...JSON.parse(text) });
      assert.deepEqual(identityOf(reworded), identityOf(unit), unit.id);
      assert.equal(definitionOf(reworded).fp, definitionOf(unit).fp, unit.id);
    }
  });

  /** Holds the identity, the definition and the diff of an edit against one another. */
  function agree(unit: AnalysisUnit, head: AnalysisUnit, at: string): boolean | undefined {
    let changed: boolean;
    try {
      changed = identityOf(head).calculation !== identityOf(unit).calculation;
    } catch (error) {
      // Not every value may be changed on its own: the result is no longer a recipe.
      if (error instanceof KernelError) return undefined;
      throw error;
    }
    const { equivalence, changes, steps, params, pins, metadata, primary_measure } = diff(
      unit,
      head,
    );
    assert.equal(definitionOf(head).fp !== definitionOf(unit).fp, changed, at);
    assert.equal(equivalence === "calculation", changed, at);
    if (!changed) assert.deepEqual(changes, [], at);
    const reported = [changes, steps, params, pins, metadata ?? []].some((list) => list.length);
    assert.equal(reported || !!primary_measure, equivalence !== "identical", at);
    const same = logicDigest(unit, registry, catalog) === logicDigest(head, registry, catalog);
    assert.equal(same, equivalence === "identical" || equivalence === "wording", at);
    return changed;
  }

  test("whatever changes the calculation changes the definition, and the diff says so", () => {
    let calculations = 0;
    for (const unit of demo.units)
      for (const form of [unit, unfold(unit, registry)])
        for (const [i, node] of form.nodes.entries())
          for (const [what, mutated] of mutations(node)) {
            const head = { ...form, nodes: form.nodes.with(i, mutated) };
            const at = `${unit.id}.${node.id}: ${what}`;
            const changed = agree(form, head, at);
            if (changed === undefined) continue;
            assert.equal(changed, true, at);
            assert.ok(diff(form, head).changes.length, at);
            calculations++;
          }
    assert.ok(calculations >= 100, `${calculations} mutations`);
  });

  test("any one value of any recipe is either wording, interface or calculation", () => {
    const compared = new Map<string, number>();
    for (const { assertions: _, invariants: _checks, ...unit } of demo.units)
      for (const [path, head] of variants(unit)) {
        if (["id", "version", "status", "space"].includes(path[0]!)) continue;
        const changed = agree(unit, head as AnalysisUnit, `${unit.id}: ${path.join(".")}`);
        if (changed !== undefined) compared.set(unit.id, (compared.get(unit.id) ?? 0) + 1);
      }
    assert.equal(compared.size, demo.units.length);
  });

  test("a step after aggregation is part of the result", () => {
    const unit = official("monthly_net_change");
    const left = edited(unit, "aligned", "join", (n) => (n.join_type = "left"));
    const [before, after] = [definitionOf(unit), definitionOf(left)];
    assert.partialDeepStrictEqual(before.result, [{ r: "match", keep: "both" }]);
    assert.partialDeepStrictEqual(after.result, [{ r: "match", keep: "left" }]);
    assert.notEqual(before.result[0]!.fp, after.result[0]!.fp);
    const { changes } = diff(unit, left);
    assert.deepEqual(
      changes.map((c) => [c.part, c.step?.step]),
      [["result", "aligned"]],
    );
  });
});

const labelsOf = (definition: Definition) => resolveLeafLabels(undefined, definition);
/** Every definition a definition holds, its own included. */
const everyDefinition = (d: Definition): Definition[] => [
  d,
  ...Object.values(d.uses).flatMap((u) => everyDefinition(u.reading)),
];
/** Parts share a label exactly when they compute the same. */
function assertInjective(definition: Definition, at: string) {
  const labels = labelsOf(definition);
  const fields = Object.values(definition.rows).flatMap((r) => Object.entries(r.fields ?? {}));
  const parts = [
    ...Object.entries(definition.figures).map(([key, { fp }]) => ({ key, fp })),
    ...fields.map(([key, { fp }]) => ({ key, fp })),
    ...Object.values(definition.uses).map(({ key, reading }) => ({
      key,
      fp: reading.measures[0]!.formula.fp,
    })),
  ];
  for (const a of parts)
    for (const b of parts)
      assert.equal(
        labels[a.key] === labels[b.key],
        a.fp === b.fp,
        `${at}: ${labels[a.key]} | ${labels[b.key]}`,
      );
  return labels;
}

describe("3 · names and degenerate formulas", () => {
  test("no two parts of a demo definition share a name unless they compute the same", () => {
    for (const unit of demo.units)
      for (const form of [unit, unfold(unit, registry)])
        for (const definition of everyDefinition(definitionOf(form))) {
          assertInjective(definition, unit.id);
          for (const { formula } of definition.measures)
            assert.deepEqual(degenerateTerms(formula), [], unit.id);
        }
  });

  test("no demo definition is worded with a column's key", () => {
    for (const unit of demo.units)
      for (const definition of everyDefinition(definitionOf(unfold(unit, registry)))) {
        const words = { labels: labelsOf(definition) };
        const said = [
          ...definition.measures.map((m) => termText(m.formula, words)),
          ...Object.values(definition.figures).flatMap((f) => [
            aggregateText(f, words),
            f.where ? termText(f.where, words) : "",
          ]),
          ...[...Object.values(definition.rows).flatMap((r) => r.steps), ...definition.result].map(
            (step) => formatRowStep(step, words),
          ),
        ];
        for (const text of said) assert.doesNotMatch(text, /[a-z]+_[a-z]+/, unit.id);
      }
  });

  const over = (expr: string, measures: object = { x: people }) =>
    recipe([
      staff,
      { id: "sum", op: "aggregate", from: "staff", by: ["organization_name"], measures },
      { id: "calc", op: "derive", from: "sum", cols: { out: { expr, title: "结果" } } },
      { id: "end", op: "select", from: "calc", cols: ["organization_name", "out"] },
    ]);
  const degenerate = (expr: string, measures?: object) => {
    const definition = definitionOf(over(expr, measures));
    const words = { labels: labelsOf(definition) };
    return degenerateTerms(definition.measures[0]!.formula).map(({ term, reason }) => [
      termText(term, words),
      reason,
    ]);
  };

  test("a guard or a branch makes another value of the one it reads", () => {
    for (const expr of [
      "CASE WHEN x > 10 THEN x ELSE NULL END / x",
      "CASE WHEN x > 10 THEN x END / x",
      "x - coalesce(x, 0)",
      "coalesce(x, 0) / x",
    ]) {
      assert.deepEqual(degenerate(expr), [], expr);
      assertInjective(definitionOf(over(expr)), expr);
    }
    const { formula } = definitionOf(over("x - coalesce(x, 0)")).measures[0]!;
    assert.equal(
      termText(formula, { labels: { "sum.x": "人数" } }),
      "人数 − 人数（缺失时按 0 计算）",
    );
  });

  test("only the part that cancels out is reported, and by its own operator", () => {
    const minus = "相减的两项为同一计算结果";
    const over = "分子与分母为同一计算结果";
    assert.deepEqual(degenerate("x + (x - x)"), [["人数 − 人数", minus]]);
    assert.deepEqual(degenerate("x / x"), [["人数 ÷ 人数", over]]);
    assert.deepEqual(degenerate("(x - x) / (x - x)"), [
      ["（人数 − 人数） ÷ （人数 − 人数）", over],
      ["人数 − 人数", minus],
      ["人数 − 人数", minus],
    ]);
    // Names do not matter: two measures that count alike are one figure.
    const twice = { x: people, y: { ...people, title: "员工数" } };
    assert.deepEqual(degenerate("x / y", twice), [["人数 ÷ 人数", over]]);
  });

  test("a share grouped by nothing is a figure over itself", () => {
    const share = official("headcount_share");
    for (const unit of [share, unfold(share, registry)]) {
      const [open, bound] = [{ group_by: ["job_level_band"] }, {}].map(
        (params) => buildDefinition(checkDemo(unit, params)).measures[0]!,
      );
      assert.deepEqual(degenerateTerms(open!.formula), []);
      assert.equal(degenerateTerms(bound!.formula).length, 1);
    }
  });

  test("namesakes are told apart by the plainest thing that differs", () => {
    const rate = (left: object, all: object) => {
      const definition = definitionOf(
        recipe([
          staff,
          { id: "senior", op: "filter", from: "staff", where: "job_level_band = '高级'" },
          { id: "base", op: "aggregate", from: "senior", by: [], measures: { all } },
          {
            id: "leaves",
            op: "scan",
            source: "leave_events",
            time: "during(start_of_year(clock), clock)",
          },
          { id: "known", op: "semi_join", left: "leaves", right: "senior", on: ["employee_id"] },
          { id: "left", op: "aggregate", from: "known", by: [], measures: { left } },
          { id: "both", op: "left_join", left: "base", right: "left", on: [] },
          { id: "rate", op: "derive", from: "both", cols: { rate: "coalesce(left, 0) / all" } },
          { id: "out", op: "select", from: "rate", cols: ["rate"] },
        ]),
      );
      const labels = assertInjective(definition, "rate");
      return [labels["left.left"], labels["base.all"]];
    };
    const { title: _, ...unnamed } = people;
    assert.deepEqual(rate(unnamed, unnamed), [
      "按员工编号去重计数（员工离职事件）",
      "按员工编号去重计数（员工月末快照）",
    ]);
    assert.deepEqual(rate(people, people), ["人数（员工离职事件）", "人数（员工月末快照）"]);
    assert.deepEqual(rate({ ...people, title: "离职人数" }, people), ["离职人数", "人数"]);
  });

  test("two calls of one metric are told apart by the titles of their arguments", () => {
    const required = compileHybridUnit({
      ...formatHybridUnit(official("active_headcount")),
      id: "banded",
      title: "分层人数",
      params: [
        { name: "group_by", type: "dimensions", title: "分组维度", default: [] },
        { name: "band", type: "string", title: "职级段" },
      ],
      steps: [
        staff,
        { id: "kept", op: "filter", from: "staff", where: "job_level_band = param(band)" },
        {
          id: "sum",
          op: "aggregate",
          from: "kept",
          by: ["param(group_by)"],
          measures: { n: people },
        },
      ],
      output: "sum",
      primary_measure: "n",
      assertions: undefined,
    });
    const local = registry.clone();
    local.register(required);
    const call = (id: string, band: string) => ({
      id,
      op: "call",
      unit_id: "banded",
      args: { group_by: [], band },
    });
    const unit = recipe([
      call("a", "高级"),
      call("b", "专家"),
      { id: "both", op: "left_join", left: "a", right: "b", on: [], right_prefix: "b_" },
      { id: "gap", op: "derive", from: "both", cols: { gap: "n - b_n" } },
      { id: "out", op: "select", from: "gap", cols: ["gap"] },
    ]);
    const checked = checkDefinition({ ...demo, registry: local, unit });
    assert.ok(checked.ok, JSON.stringify(checked));
    const labels = Object.values(labelsOf(buildDefinition(checked.checked)));
    assert.deepEqual(labels, ["分层人数（职级段 = 高级）", "分层人数（职级段 = 专家）"]);
  });

  /** `n` by organisation over itself, the right operand read through `right` and joined on. */
  const matchedOver = (right: object[], join: object = { op: "left_join" }, expr = "high_n / n") =>
    recipe([
      staff,
      {
        id: "sum",
        op: "aggregate",
        from: "staff",
        by: ["organization_name"],
        measures: { n: people },
      },
      ...right,
      { id: "both", left: "sum", right: "high", on: ["organization_name"], ...join },
      { id: "calc", op: "derive", from: "both", cols: { share: { expr, title: "占比" } } },
      { id: "out", op: "select", from: "calc", cols: ["organization_name", "share"] },
    ]);
  const big = { id: "big", op: "filter", from: "sum", where: "n > 900" };
  const high = (expr = "n", from = "big") => [
    { id: "named", op: "derive", from, cols: { high_n: expr } },
    { id: "high", op: "select", from: "named", cols: ["organization_name", "high_n"] },
  ];

  test("a figure whose groups were filtered before the join is not the figure itself", () => {
    const definition = definitionOf(matchedOver([big, ...high()]));
    const { formula } = definition.measures[0]!;
    assert.ok(formula.t === "op");
    const [high_n, n] = formula.args;
    assert.notEqual(high_n!.fp, n!.fp);
    assert.deepEqual(degenerateTerms(formula), []);
    const labels = assertInjective(definition, "share");
    assert.equal(termText(formula, { labels }), "人数（限 人数 > 900） ÷ 人数");
  });

  test("whether a group is matched is part of the value, wherever it can be missing", () => {
    const [plain, ...others] = [
      high("n", "sum"),
      [big, ...high()],
      [{ ...big, where: "n > 500" }, ...high()],
      [big, ...high("coalesce(n, 0)")],
      [{ id: "big", op: "sort_limit", from: "sum", order: ["n desc"], limit: 3 }, ...high()],
    ].map((right) => definitionOf(matchedOver(right)).measures[0]!.formula);
    // Every group is still there, so the right side is the left one read again.
    assert.equal(degenerateTerms(plain!).length, 1);
    for (const formula of others) assert.deepEqual(degenerateTerms(formula), []);
    assert.equal(new Set([plain!, ...others].map(({ fp }) => fp)).size, 5);
    // Groups matched on both sides hold the same value twice, whatever was dropped.
    const inner = definitionOf(matchedOver([big, ...high()], { op: "inner_join" }));
    assert.equal(degenerateTerms(inner.measures[0]!.formula).length, 1);
  });

  test("a left side that dropped groups is as conditional in a full join", () => {
    const unit = recipe([
      staff,
      {
        id: "sum",
        op: "aggregate",
        from: "staff",
        by: ["organization_name"],
        measures: { n: people },
      },
      big,
      ...high(),
      { id: "both", op: "full_join", left: "high", right: "sum", on: ["organization_name"] },
      { id: "calc", op: "derive", from: "both", cols: { share: "high_n / n" } },
      { id: "out", op: "select", from: "calc", cols: ["organization_name", "share"] },
    ]);
    const definition = definitionOf(unit);
    const { formula } = definition.measures[0]!;
    assert.deepEqual(degenerateTerms(formula), []);
    const labels = assertInjective(definition, "share");
    assert.equal(termText(formula, { labels }), "人数（限 人数 > 900） ÷ 人数");
  });

  test("only a formula that adds nothing to the metric's name is a tautology", () => {
    const tautology = (id: string, title = official(id).title) => {
      const definition = definitionOf(official(id));
      return isTautologyFormula(definition.measures[0]!, definition, title);
    };
    assert.equal(tautology("active_headcount"), true);
    assert.equal(tautology("q12_survey_participation_rate"), false);
    // An average of monthly counts under the metric's own name still has its months to tell.
    assert.equal(tautology("ytd_avg_headcount", "月均在职人数"), false);
  });
});

/** The changes of a diff in words: part, before, after. */
function changesOf({ changes, labels }: DefinitionDiff) {
  return changes.map((change): [string, string | undefined, string | undefined] => {
    const say = (side: "before" | "after") => {
      const words = { labels: labels[side === "before" ? "base" : "head"] };
      switch (change.part) {
        case "value_unit":
          return change[side] && unitLabel({ value_unit: change[side] });
        case "formula":
        case "condition":
          return change[side] && termText(change[side], words);
        case "aggregate":
          return aggregateText(change[side], words);
        case "rows":
        case "result":
          return change[side] && formatRowStep(change[side], words);
        case "field":
          return change[side] && termText(change[side].term, words);
        case "grouping":
          return change[side].map((c) => c.title).join("、");
      }
    };
    return [change.part, say("before"), say("after")];
  });
}
/** Titles that stayed while what they name changed. */
const kept = ({ changes, labels }: DefinitionDiff) =>
  new Set(
    changes.flatMap(({ affects }) =>
      affects.flatMap((a) => (a.name_kept ? [labels.head[a.figure ?? a.measure]] : [])),
    ),
  );

describe("4 · a diff points at what changed and nothing else", () => {
  const rate = official("ytd_voluntary_turnover_rate");
  const both = new Set(["年初至今主动离职率", "年初至今主动离职人数"]);
  const leavers = (n: { measures: Record<string, MeasureSpec> }) =>
    n.measures.voluntary_leavers as LeafMeasure;

  test("a condition taken out of an unfolded numerator leaves the denominator alone", () => {
    for (const opened of [unfold(rate, registry), unfold(rate, registry, ["events"])]) {
      const result = diff(
        rate,
        edited(opened, "events", "aggregate", (n) => delete leavers(n).where),
      );
      assert.deepEqual(changesOf(result), [["condition", "离职类型 = 主动离职", undefined]]);
      assert.deepEqual(kept(result), both);
      assert.deepEqual(result.changes[0]!.affects, [
        { measure: "voluntary_turnover_rate", name_kept: true },
        { measure: "voluntary_turnover_rate", figure: "events.voluntary_leavers", name_kept: true },
      ]);
      assert.deepEqual(
        result.steps.map((s) => s.site),
        [{ step: "leaves_by_org", via: ["events"], title: "年初至今主动离职人数" }],
      );
    }
  });

  test("a name is only kept where it is the same name", () => {
    const opened = unfold(rate, registry, ["events"]);
    const renamed = edited(opened, "events", "aggregate", (n) => {
      delete leavers(n).where;
      leavers(n).title = "年初至今离职人数";
    });
    assert.deepEqual(kept(diff(rate, renamed)), new Set(["年初至今主动离职率"]));
  });

  test("steps upstream of a figure reach its name too", () => {
    const opened = unfold(rate, registry, ["events"]);
    const matched = diff(rate, without(opened, "events__leavers_in_pop"));
    assert.deepEqual(changesOf(matched), [
      ["rows", "仅保留在「员工月末快照」中出现的记录（按员工编号匹配）", undefined],
    ]);
    assert.deepEqual(kept(matched), both);

    const filtered = recipe([
      staff,
      { id: "senior", op: "filter", from: "staff", where: "job_level_band = '高级'" },
      { id: "sum", op: "aggregate", from: "senior", by: [], measures: { n: people } },
    ]);
    const all = diff(filtered, without(filtered, "senior"));
    assert.deepEqual(changesOf(all), [["rows", "仅保留 职级 = 高级", undefined]]);
    assert.deepEqual(kept(all), new Set(["人数"]));
  });

  test("a changed output or row-level column keeps its name just as visibly", () => {
    const output = diff(
      rate,
      edited(rate, "result", "derive", (n) => {
        const column = n.columns.voluntary_turnover_rate!;
        column.expr = strippedOf(column.expr)!;
      }),
    );
    assert.deepEqual(kept(output), new Set(["年初至今主动离职率"]));
    assert.deepEqual(changesOf(output), [
      ["formula", "年初至今主动离职人数（缺失时按 0 计算）", "年初至今主动离职人数"],
    ]);

    const banded = (band: string) =>
      recipe([
        staff,
        {
          id: "sorted",
          op: "derive",
          from: "staff",
          cols: { senior: { expr: `job_level_band IN (${band})`, title: "是否资深" } },
        },
        {
          id: "sum",
          op: "aggregate",
          from: "sorted",
          by: [],
          measures: { n: { ...people, where: "senior = TRUE", title: "资深人数" } },
        },
      ]);
    const column = diff(banded("'高级'"), banded("'高级', '专家'"));
    assert.deepEqual(changesOf(column), [["field", "职级 ∈ 高级", "职级 ∈ 高级、专家"]]);
    assert.deepEqual(kept(column), new Set(["资深人数"]));
  });

  test("conditions swapped between numerator and denominator are two changes, each in its place", () => {
    const unit = official("q12_q01_favorability");
    const swapped = edited(unit, "q12_summary", "survey_summarize", (n) => {
      const m = n.measures.q01_favorability;
      assert.ok(m?.op === "safe_ratio");
      const { numerator, denominator } = m;
      assert.ok(numerator.op !== "safe_ratio" && denominator.op !== "safe_ratio");
      [numerator.where, denominator.where] = [denominator.where, numerator.where];
    });
    const result = diff(unit, swapped);
    const [top, valid] = ["Q01 高分认同（4-5分） = 1", "Q01 工作期望清晰 非空"];
    assert.deepEqual(changesOf(result), [
      ["condition", top, valid],
      ["condition", valid, top],
    ]);
    assert.deepEqual(
      result.changes.map(({ affects }) => affects.map((a) => result.labels.head[a.figure!])),
      [
        [undefined, "Q01 打 4–5 分的答卷数"],
        [undefined, "Q01 有效答卷数"],
      ],
    );
  });

  test("operands trading places or another metric in one's place change the formula itself", () => {
    const turned = edited(rate, "result", "derive", (n) => {
      const { expr } = n.columns.voluntary_turnover_rate!;
      assert.ok(expr.kind === "binary");
      [expr.left, expr.right] = [expr.right, expr.left];
    });
    const [leavers, staff] = ["年初至今主动离职人数（缺失时按 0 计算）", "月均在职人数"];
    assert.deepEqual(changesOf(diff(rate, turned)), [
      ["formula", `${leavers} ÷ ${staff}`, `${staff} ÷ ${leavers}`],
    ]);

    const net = official("monthly_net_change");
    const other = edited(net, "leavers", "call", (n) => {
      n.unit_id = "ytd_voluntary_leavers";
    });
    const column = edited(other, "result", "derive", (n) => {
      n.columns = JSON.parse(
        JSON.stringify(n.columns).replaceAll('"leaver_count"', '"voluntary_leavers"'),
      );
    });
    const joined = (metric: string) => `与「${metric}」合并对齐，两侧都保留`;
    const [monthly, yearly] = ["当月离职人数", "年初至今主动离职人数"];
    assert.deepEqual(changesOf(diff(net, column)), [
      ["result", joined(monthly), joined(yearly)],
      ["formula", monthly, yearly],
    ]);
  });

  test("another period is one change of the read, not of every column read", () => {
    const unit = official("active_headcount");
    const result = diff(
      unit,
      edited(unit, "base", "scan", (n) => {
        n.time = { mode: "at", point: { kind: "start_of_year", of: { kind: "clock" } } };
      }),
    );
    assert.deepEqual(
      result.changes.map((c) => [c.part, c.step?.step]),
      [["rows", "base"]],
    );
  });

  test("a step moved into the recipe is told by its content, and an added one stands alone", () => {
    const unit = official("active_headcount");
    const renamed = JSON.parse(JSON.stringify(unit).replaceAll('"base"', '"snapshot"'));
    assert.equal(diff(unit, renamed).equivalence, "identical");
    const added = compileHybridUnit({
      ...formatHybridUnit(unit),
      steps: formatHybridUnit(unit).steps.flatMap((step): CanonicalHybridStep[] =>
        step.op === "aggregate"
          ? [
              { id: "senior", op: "filter", from: step.from, where: "job_level_band = '高级'" },
              { ...step, from: "senior" },
            ]
          : [step],
      ),
    });
    const { steps, unchanged_steps, changes } = diff(unit, added);
    assert.deepEqual(
      steps.map((s) => [s.site.step, !!s.before, !!s.after]),
      [
        ["by_org", true, true],
        ["senior", false, true],
      ],
    );
    assert.equal(unchanged_steps, 1);
    assert.equal(changes.length, 1);
  });

  test("two changes of like literals in unlike places are told by the operation around them", () => {
    const shifted = (by: number) =>
      recipe([
        staff,
        { id: "sum", op: "aggregate", from: "staff", by: [], measures: { x: people } },
        { id: "calc", op: "derive", from: "sum", cols: { out: `(x + ${by}) / (x - ${by})` } },
        { id: "end", op: "select", from: "calc", cols: ["out"] },
      ]);
    assert.deepEqual(changesOf(diff(shifted(1), shifted(2))), [
      ["formula", "人数 + 1", "人数 + 2"],
      ["formula", "人数 − 1", "人数 − 2"],
    ]);
  });

  test("a join that keeps the left side says so, and so does a change of it", () => {
    const joined = (op: string) =>
      recipe([
        staff,
        {
          id: "sum",
          op: "aggregate",
          from: "staff",
          by: ["organization_name"],
          measures: { n: people },
        },
        { id: "senior", op: "filter", from: "staff", where: "job_level_band = '高级'" },
        {
          id: "part",
          op: "aggregate",
          from: "senior",
          by: ["organization_name"],
          measures: { senior_n: { ...people, title: "高级人数" } },
        },
        { id: "both", op, left: "sum", right: "part", on: ["organization_name"] },
        { id: "calc", op: "derive", from: "both", cols: { rate: "senior_n / n" } },
        { id: "end", op: "select", from: "calc", cols: ["organization_name", "rate"] },
      ]);
    const [change] = diff(joined("left_join"), joined("full_join")).changes;
    assert.ok(change?.part === "result" && change.before && change.after);
    const said = (step: typeof change.before) => formatRowStep(step!, { labels: {} }, "分组");
    assert.match(said(change.before), /^关联.*，仅保留左侧分组$/);
    assert.match(said(change.after), /两侧都保留/);
  });

  test("only the call that was opened is shown step by step", () => {
    const opened = unfold(rate, registry, ["events"]);
    assert.deepEqual(
      opened.nodes.filter((n) => n.op === "call").map((n) => n.id),
      ["base"],
    );
    assert.equal(diff(rate, opened).equivalence, "identical");
    assert.throws(() => unfold(rate, registry, ["aligned"]), KernelError);
    assert.deepEqual(unfold(rate, registry, []).nodes, rate.nodes);
  });
});

const draftOf = (unit: AnalysisUnit): AnalysisUnit => ({
  ...unit,
  status: "draft",
  space: "personal",
});
const seal = (unit: AnalysisUnit) => certify(unit, { version: "2", validation: demo });
const refusals = (unit: AnalysisUnit) => {
  const result = seal(unit);
  return result.ok ? [] : result.diagnostics.map((d) => [d.code, d.node_id]);
};

describe("5 · official figures are named", () => {
  /** The unit with the title of its n-th aggregate replaced, or `undefined` when it has fewer. */
  function retitled(unit: AnalysisUnit, index: number, title: string | undefined) {
    const copy = structuredClone(unit);
    const leaf = copy.nodes.flatMap((node) =>
      node.op === "aggregate" || node.op === "survey_summarize"
        ? Object.values(node.measures).flatMap(leavesOf)
        : [],
    )[index];
    if (!leaf) return undefined;
    if (title === undefined) delete leaf.title;
    else leaf.title = title;
    return draftOf(copy);
  }

  test("certification accepts a name in any language and refuses none, blank or missing", () => {
    let figures = 0;
    for (const unit of demo.units)
      for (let i = 0; retitled(unit, i, "x"); i++) {
        figures++;
        for (const title of ["在职人数", "Active headcount"])
          assert.deepEqual(refusals(retitled(unit, i, title)!), [], `${unit.id} ${title}`);
        for (const title of [undefined, "", " \t"]) {
          const draft = retitled(unit, i, title)!;
          assert.deepEqual(
            [...new Set(refusals(draft).map(([code]) => code))],
            ["LIFECYCLE_INVALID"],
            unit.id,
          );
          assert.equal(checkDefinition({ ...demo, unit: draft }).ok, true, "a draft may wait");
        }
      }
    assert.ok(figures >= 25, `${figures} figures`);
  });

  const { title: _, ...unnamed } = people;
  const nested = (first: object, second: object) =>
    recipe([
      staff,
      {
        id: "first",
        op: "aggregate",
        from: "staff",
        by: ["organization_name"],
        measures: {
          avg_age: { op: "avg", column: "age", title: "平均年龄" },
          active_headcount: first,
        },
      },
      { id: "second", op: "aggregate", from: "first", by: [], measures: { out: second } },
    ]);

  test("a figure another aggregate reads is named too, wherever it is read", () => {
    const where = { op: "count", where: "active_headcount > 100", title: "大组织数" };
    const corr = {
      op: "corr",
      column: "avg_age",
      column_b: "active_headcount",
      title: "年龄与规模的相关系数",
    };
    for (const second of [where, corr]) {
      assert.deepEqual(refusals(nested(unnamed, second)), [["LIFECYCLE_INVALID", "first"]]);
      assert.deepEqual(refusals(nested(people, second)), []);
    }
  });

  test("an output nobody named is refused, and so is an aggregate no formula reads", () => {
    const doubled = (unused: object, title?: string) =>
      recipe([
        staff,
        { id: "a", op: "aggregate", from: "staff", by: [], measures: { staff: people, unused } },
        { id: "d", op: "derive", from: "a", cols: { double: { expr: "staff * 2", title } } },
        { id: "o", op: "select", from: "d", cols: ["double"] },
      ]);
    assert.deepEqual(refusals(doubled(people)), [["LIFECYCLE_INVALID", "d"]]);
    assert.deepEqual(refusals(doubled(unnamed, "Double")), [["LIFECYCLE_INVALID", "a"]]);
    assert.deepEqual(refusals(doubled(people, "Double")), []);
  });

  test("sealing a draft changes no calculation, and floating calls only gain their pin", () => {
    for (const unit of demo.units) {
      const draft = draftOf(unit);
      const floating = {
        ...draft,
        nodes: draft.nodes.map((n) => (n.op === "call" ? { ...n, version: undefined } : n)),
      };
      for (const before of [draft, floating]) {
        const sealed = seal(before);
        assert.ok(sealed.ok, unit.id);
        assert.deepEqual(identityOf(sealed.unit), identityOf(before), unit.id);
        assert.deepEqual(sealed.unit.nodes, unit.nodes, unit.id);
        assert.equal(diff(before, sealed.unit).equivalence, "identical", unit.id);
      }
    }
  });
});

describe("6 · equal ways of writing one recipe", () => {
  test("the only measure is the primary one, said or not", () => {
    for (const unit of demo.units) {
      const { primary_measure, ...implicit } = unit;
      const measures = define(unit).output_columns.filter((c) => c.role === "measure");
      if (measures.length !== 1) continue;
      assert.equal(define(implicit).unit.primary_measure, primary_measure, unit.id);
      assert.deepEqual(identityOf(implicit), identityOf(unit), unit.id);
      assert.equal(diff(implicit, unit).equivalence, "identical", unit.id);
      assert.equal(
        logicDigest(implicit, registry, catalog),
        logicDigest(unit, registry, catalog),
        unit.id,
      );
    }
  });

  test("another title is wording, another default or primary measure is interface", () => {
    const unit = official("active_headcount");
    const params = (change: object) => ({
      ...unit,
      params: unit.params.map((p) => ({ ...p, ...change })),
    });
    const titled = diff(unit, params({ title: "切片" }));
    assert.equal(titled.equivalence, "wording");
    assert.deepEqual(
      titled.params.map((p) => [p.before?.title, p.after?.title]),
      [["分组维度", "切片"]],
    );
    assert.equal(diff(unit, { ...unit, description: "另一种说明" }).equivalence, "wording");
    assert.equal(diff(unit, params({ default: [] })).equivalence, "interface");

    const two = (primary_measure: string) =>
      recipe(
        [
          staff,
          {
            id: "sum",
            op: "aggregate",
            from: "staff",
            by: [],
            measures: { n: people, age: { op: "avg", column: "age", title: "平均年龄" } },
          },
        ],
        { primary_measure },
      );
    const other = diff(two("n"), two("age"));
    assert.equal(other.equivalence, "interface");
    assert.deepEqual(other.primary_measure, { before: "n", after: "age" });
  });

  test("measures have no order, only the primary one stands out", () => {
    const ages = { op: "avg", column: "age", title: "平均年龄" };
    const listed = (measures: object) =>
      recipe([staff, { id: "sum", op: "aggregate", from: "staff", by: [], measures }], {
        primary_measure: "n",
      });
    const [one, other] = [listed({ n: people, ages }), listed({ ages, n: people })];
    assert.deepEqual(identityOf(other), identityOf(one));
    assert.equal(diff(one, other).equivalence, "identical");
  });

  test("conditions have no order, and a comparison no side", () => {
    const filtered = (where: string) =>
      identityOf(
        recipe([
          staff,
          { id: "kept", op: "filter", from: "staff", where },
          { id: "sum", op: "aggregate", from: "kept", by: [], measures: { n: people } },
        ]),
      ).calculation;
    const written = filtered("age >= 30 AND job_level_band IN ('高级', '专家')");
    assert.equal(filtered("job_level_band IN ('专家', '高级') AND 30 <= age"), written);
    assert.notEqual(filtered("job_level_band IN ('专家', '高级') AND 30 < age"), written);
  });

  test("what a source is called or how it is stored is no part of a calculation", () => {
    const presented = structuredClone(catalog);
    for (const source of Object.values(presented.sources)) {
      source.title += "（新）";
      for (const column of Object.values(source.columns)) column.title += "（新）";
    }
    const promised = structuredClone(catalog);
    promised.sources.employee_snapshot!.columns.age!.quantity = "stock";
    const unit = official("avg_age");
    const digest = logicDigest(unit, registry, catalog);
    assert.equal(logicDigest(unit, registry, presented), digest);
    assert.notEqual(logicDigest(unit, registry, promised), digest);
  });
});

describe("7 · known figures are held against a run", async () => {
  const fx = await buildFixture();
  after(() => fx.cleanup());
  const check = async (
    unit: AnalysisUnit,
    ...figures: Pick<FigureCheckSpec, "column" | "expect" | "decimals" | "row_where">[]
  ) => {
    const result = await verifyFigures(
      {
        unit,
        instance: fx.instance,
        catalog: fx.catalog,
        manifest: fx.manifest,
        registry: new UnitRegistry(),
        viewer: VIEWERS.all,
      },
      figures.map((figure) =>
        FigureCheckSpecSchema.parse({
          clock: { kind: "point", at: "2026-11" },
          params: {},
          ...figure,
        }),
      ),
    );
    if (!result.ok) assert.fail(JSON.stringify(result.diagnostics));
    return result.outcomes;
  };

  test("a rounded figure matches what rounds to it, a whole one only itself", async () => {
    const measured = recipe([
      { id: "staff", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "sum", op: "aggregate", from: "staff", by: [], measures: { n: people } },
      {
        id: "rates",
        op: "derive",
        from: "sum",
        cols: { low: "0.03214 * n / n", high: "0.033 * n / n", loss: "0 - 0.0126 * n / n" },
      },
    ]);
    const [found] = await check(measured, { column: "n", expect: 0, decimals: 0 });
    const count = Number(found?.actual);
    assert.ok(Number.isInteger(count) && count > 0);
    const cases: [string, number, number, boolean][] = [
      ["n", count, 0, true],
      ["n", count + 1, 0, false],
      ["low", 0.032, 3, true],
      ["low", 0.0321, 4, true],
      ["low", 0.0322, 4, false],
      ["high", 0.032, 3, false],
      ["loss", -0.013, 3, true],
      ["loss", -0.012, 3, false],
      // A whole number is a claim about every digit, not about the nearest one.
      ["low", 0, 0, false],
    ];
    const outcomes = await check(
      measured,
      ...cases.map(([column, expect, decimals]) => ({ column, expect, decimals })),
    );
    assert.deepEqual(
      outcomes.map((o) => o.passed),
      cases.map(([, , , passed]) => passed),
    );
  });

  test("a rounded figure is what the value rounds to, half away from zero, and nothing near it", async () => {
    const constant = recipe([
      { id: "staff", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "sum", op: "aggregate", from: "staff", by: [], measures: { n: people } },
      {
        id: "values",
        op: "derive",
        from: "sum",
        cols: {
          eighth: "0.125 * n / n",
          just_under: "0.1249999999999999 * n / n",
          loss: "0 - 0.125 * n / n",
          six: "6 * n / n",
          cents: "1.005 * n / n",
          tiny: "0.0000004 * n / n",
        },
      },
    ]);
    const cases: [string, number, number, boolean | RegExp][] = [
      ["eighth", 0.13, 2, true],
      ["eighth", 0.12, 2, false],
      ["eighth", 0.125, 2, /小数位数超过了注明的 2 位/],
      ["eighth", 0.125, 3, true],
      ["eighth", 0.1, 1, true],
      // No double-rounding: 0.1249999999999999 sits below 0.125 and rounds to 0.12, never 0.13.
      ["just_under", 0.12, 2, true],
      ["just_under", 0.13, 2, false],
      ["just_under", 0.13000000000000003, 2, /小数位数超过了注明的 2 位/],
      ["loss", -0.13, 2, true],
      ["loss", -0.12, 2, false],
      // Held as 1.00499999999999989…, and still 1.005 to whoever wrote it.
      ["cents", 1.01, 2, true],
      ["cents", 1, 2, false],
      ["six", 6, 12, true],
      ["six", 6.000000000001, 12, false],
      ["six", 6, 0, true],
      ["six", 6.000000000001, 0, /小数位数超过了注明的 0 位/],
      ["six", 6.4, 0, /小数位数超过了注明的 0 位/],
      ["tiny", 0, 6, true],
      ["tiny", 0.000001, 6, false],
      ["six", 1234567, 12, /超过 15 位有效数字/],
    ];
    const outcomes = await check(
      constant,
      ...cases.map(([column, expect, decimals]) => ({ column, expect, decimals })),
    );
    for (const [i, [column, expect, decimals, holds]] of cases.entries()) {
      const at = `${column} ${expect} to ${decimals}`;
      assert.equal(outcomes[i]!.passed, holds === true, at);
      if (holds instanceof RegExp) assert.match(outcomes[i]!.detail ?? "", holds, at);
      else assert.equal(outcomes[i]!.detail, undefined, at);
    }
  });

  test("only a measure can be held against a figure, not the group it stands in", async () => {
    const byLevel = recipe([
      { id: "staff", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "sum",
        op: "aggregate",
        from: "staff",
        by: ["management_level"],
        measures: { n: people },
      },
    ]);
    const row_where = { management_level: 1 };
    const [group, measure, missing] = await check(
      byLevel,
      { column: "management_level", expect: 1, decimals: 0, row_where },
      { column: "n", expect: 0, decimals: 0, row_where },
      { column: "nobody", expect: 1, decimals: 0, row_where },
    );
    assert.equal(group!.passed, false);
    assert.equal(group!.actual, undefined);
    assert.match(group!.detail!, /^只能核对指标度量列，不能核对维度列「.+」$/);
    assert.ok(Number(measure!.actual) > 0);
    assert.equal(missing!.detail, "结果中没有列「nobody」");
  });

  test("each figure is held against the run its own parameters ask for", async () => {
    const unit = promotedRetentionDraft();
    const column = "promoted";
    const [now] = await check(unit, { column, expect: 0, decimals: 0 });
    const earlier = { params: { promo_year: 2024 } };
    const asked = await check(
      unit,
      { column, expect: now!.actual as number, decimals: 0 },
      { ...earlier, column, expect: now!.actual as number, decimals: 0 },
    );
    assert.deepEqual(
      asked.map((o) => o.passed),
      [true, false],
    );
  });

  test("rounded values preserve the resolution of scaled reports and distinguish exact integers", async () => {
    const measured = recipe([
      { id: "staff", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "sum", op: "aggregate", from: "staff", by: [], measures: { n: people } },
      {
        id: "values",
        op: "derive",
        from: "sum",
        cols: {
          amount: "102257152.18 * n / n",
          balance: "32400 * n / n",
          loss: "0 - 32500 * n / n",
          tail: "102257100.00000001 + n - n",
          small: "0.0321 * n / n",
        },
      },
    ]);
    const cases: [string, number, FigureCheckSpec["decimals"], boolean | RegExp][] = [
      ["amount", 102257152, 0, false],
      ["amount", 102257152, "units", true],
      ["amount", 102257000, -3, true],
      ["amount", 102257000, -2, false],
      ["amount", 102257152, -3, /1000 的整数倍/],
      ["balance", 32000, -3, true],
      ["balance", 32000, -2, false],
      ["loss", -33000, -3, true],
      ["loss", -32000, -3, false],
      ["tail", 102257100, "units", true],
      ["small", 0, 0, false],
      ["small", 0, "units", true],
      ["small", Number.MAX_SAFE_INTEGER + 1, 0, /安全整数/],
    ];
    const outcomes = await check(
      measured,
      ...cases.map(([column, expect, decimals]) => ({ column, expect, decimals })),
    );
    for (const [index, [column, expect, decimals, holds]] of cases.entries()) {
      const outcome = outcomes[index]!;
      assert.equal(outcome.passed, holds === true, `${column} ${expect} to ${decimals}`);
      if (holds instanceof RegExp) assert.match(outcome.detail ?? "", holds);
    }
  });
  test("report precision ranges from hundred millions to 12 decimal places", () => {
    const accepts = (decimals: unknown) =>
      FigureCheckSpecSchema.safeParse({
        clock: { kind: "point", at: "2026-11" },
        params: {},
        column: "rate",
        expect: 0.032,
        decimals,
      }).success;
    for (const decimals of [-8, -1, 0, "units", 3, 12]) assert.equal(accepts(decimals), true);
    for (const decimals of [-9, 1.5, 13, "0", undefined]) assert.equal(accepts(decimals), false);
    // Recorded snapshots keep every significant digit of the stored double.
    assert.equal(formatExactValue(0.03212345678901234, { quantity: "rate" }), "3.212345678901234%");
  });
});
