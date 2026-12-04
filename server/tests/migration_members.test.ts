import { strict as assert } from "node:assert";
import { test } from "node:test";
import { cube } from "../src/cli/v1_contract.ts";
import { convertMeasure } from "../src/cli/v1_members.ts";
import { metricSchema } from "@pa/semantic";

test("v1 migration preserves distinct counts, numeric predicates, rolling windows and privacy metadata", () => {
  const sample = cube.parse({
    name: "fixture",
    title: "Fact",
    description: "Fictional fact",
    measures: [
      {
        name: "eligible",
        type: "count_distinct",
        sql: "{CUBE}.entity_id",
        title: "Eligible",
        description: "Distinct eligible entities.",
        filters: [
          { sql: "{CUBE}.score BETWEEN 10 AND 20" },
          { sql: "{CUBE}.weight >= 1" },
          { sql: "{CUBE}.category IS NOT NULL" },
          { sql: "{CUBE}.category <> 'unknown'" },
        ],
        rolling_window: { trailing: "12 months", offset: "end" },
        meta: {
          metric_domain_id: "metric_domain:sample",
          time_contract: { aggregation: "sum", window: "selected" },
          decimals: 0,
          sensitivity: "restricted",
          incompatible_dimensions: [{ member: "category", reason: "Use the overall population." }],
          result_guards: [{ kind: "minimum_support", support_measure: "support", threshold: 5 }],
        },
      },
    ],
  });
  const m = metricSchema.parse(convertMeasure(sample.measures[0], "fixture", true));
  assert.ok("agg" in m);
  assert.deepEqual(m.agg, {
    op: "count_distinct",
    column: "entity_id",
    where: [
      { column: "score", op: "between", value: [10, 20] },
      { column: "weight", op: "gte", value: 1 },
      { column: "category", op: "is_not_null" },
      { column: "category", op: "none_of", value: ["unknown"] },
    ],
  });
  assert.deepEqual(m.time_contract.window, { rolling_months: 12 });
  assert.equal(m.decimals, 0);
  assert.equal(m.sensitivity, "restricted");
  assert.equal(m.guards?.[0].support_metric, "support");
  assert.equal(m.incompatible_dimensions?.[0].dimension, "category");
});

test("v1 migration converts bounded CASE WHEN averages and ratio/net-difference formulas", () => {
  const sample = cube.parse({
    name: "fixture",
    title: "Fact",
    description: "Fictional fact",
    dimensions: [
      {
        name: "level_node",
        title: "Level Node",
        description: "Hierarchy node.",
        type: "string",
        meta: { dimension_group: "org", user_note: true },
      },
    ],
    measures: [
      {
        name: "avg_valid_age",
        type: "avg",
        sql: "CASE WHEN age BETWEEN 16 AND 80 THEN age END",
        title: "Average Valid Age",
        description: "Bounded average.",
        meta: {
          metric_domain_id: "metric_domain:sample",
          time_contract: { aggregation: "last", window: "selected" },
        },
      },
      {
        name: "net_score_rate",
        type: "number",
        format: "percent",
        sql: "1.0 * ({promoters} - {detractors}) / nullif({respondents}, 0)",
        title: "Net Score Rate",
        description: "Promoters minus detractors over respondents.",
        meta: {
          metric_domain_id: "metric_domain:sample",
          decimals: 0,
          time_contract: { aggregation: "last", window: "selected" },
        },
      },
    ],
  });
  const avgMetric = metricSchema.parse(convertMeasure(sample.measures[0], "fixture", true));
  assert.ok("agg" in avgMetric);
  assert.deepEqual(avgMetric.agg, {
    op: "avg",
    column: "age",
    where: [{ column: "age", op: "between", value: [16, 80] }],
  });
  const rateMetric = metricSchema.parse(convertMeasure(sample.measures[1], "fixture", true));
  assert.ok("formula" in rateMetric);
  assert.deepEqual(rateMetric.formula, {
    op: "ratio",
    left: {
      op: "sub",
      left: { metric: "promoters", missing: "zero" },
      right: { metric: "detractors", missing: "zero" },
    },
    right: { metric: "respondents", missing: "null" },
  });
});
