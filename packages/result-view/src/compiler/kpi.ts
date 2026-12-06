import { rowBucketIndex, type PresentationPlan, type QueryResult } from "@pa/semantic";
import type { TotalBand } from "../components/ViewModels.ts";
import { periodLabel, toCell } from "./format.ts";

export function compileKpi(
  result: QueryResult,
  { totals }: Extract<PresentationPlan, { type: "kpi" }>,
): TotalBand {
  if (totals.kind === "aggregate") {
    return {
      metrics: totals.metrics.map((metric) => ({ ...metric, value: toCell(metric.value) })),
    };
  }
  const row = result.rows[0];
  const bucketIndex =
    rowBucketIndex(row, result.metadata.buckets.length) ??
    Math.max(result.metadata.selection_scope.anchor_bucket, 0);
  return {
    metrics: totals.measures.map((measure) => {
      const effective = measure.periods?.[bucketIndex];
      const period =
        effective?.evaluated ?? effective ?? result.metadata.buckets[bucketIndex] ?? measure.period;
      return {
        column: measure.key,
        label: measure.title,
        value: toCell(row[measure.key]),
        format: measure.format ?? "number",
        decimals: measure.decimals,
        ...(period && { period: { from: period.from, to: period.to, label: periodLabel(period) } }),
        comparisons: [],
      };
    }),
  };
}
