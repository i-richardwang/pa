import {
  companionShareColumn,
  resultNumber,
  type PresentationPlan,
  type QueryResult,
} from "@pa/semantic";
import { buildCartesianChart, buildHorizontalBarChart, SERIES_COLORS } from "../chart_config.ts";
import type { ChartRow, ChartSourceRow, SeriesDef, ViewChart } from "../components/ViewModels.ts";
import { monthRangeLabel, periodLabel } from "./format.ts";
import {
  buildLabelColumnMap,
  comparisonDeltaIndex,
  formatBucketLabels,
  resolveDimensionDisplay,
} from "./result_coordinates.ts";

type CartesianPlan = Extract<PresentationPlan, { type: "bar" | "line" }>;

function overlayPeriodTitle(result: QueryResult, indices: number[]): string {
  const first = result.metadata.buckets[indices[0]];
  let { from, to } = first;
  for (const index of indices) {
    const bucket = result.metadata.buckets[index];
    if (bucket.from < from) from = bucket.from;
    if (bucket.to > to) to = bucket.to;
  }
  return /^\d{4}-\d{2}$/.test(from) && /^\d{4}-\d{2}$/.test(to)
    ? monthRangeLabel(from, to)
    : periodLabel({ from, to });
}

export function compileCartesian(
  result: QueryResult,
  plan: Extract<CartesianPlan, { type: "line" }>,
): ViewChart<"line">;
export function compileCartesian(
  result: QueryResult,
  plan: Extract<CartesianPlan, { type: "bar" }>,
): ViewChart<"bar">;
export function compileCartesian(
  result: QueryResult,
  plan: CartesianPlan,
): ViewChart<"line" | "bar"> {
  const grid = plan.grid;
  const labelMap = buildLabelColumnMap(result);
  const firstBuckets = grid.series[0]?.buckets;
  const overlayLabels = firstBuckets
    ? formatBucketLabels(firstBuckets.map((index) => result.metadata.buckets[index]))
    : undefined;
  const bucketLabels = formatBucketLabels(result.metadata.buckets);
  function labelOf(coordinate: (typeof grid.categories)[number]) {
    return coordinate.kind === "bucket"
      ? bucketLabels[coordinate.index]
      : resolveDimensionDisplay(
          result.rows[coordinate.source],
          coordinate.column,
          labelMap.get(coordinate.column),
        ).label;
  }

  const categories = overlayLabels ?? grid.categories.map(labelOf);
  const dimension = grid.categories.find((coordinate) => coordinate.kind === "dimension");
  const categoryTitle = dimension
    ? result.columns.find((column) => column.key === dimension.column)?.title
    : undefined;
  const rows: ChartRow[] = categories.map(() => ({}));
  const sourceRows: ChartSourceRow[] = categories.map(() => ({}));
  const deltas = comparisonDeltaIndex(result);
  const overlayBaseline = grid.series[1]?.buckets;
  const mainSeries = grid.series.findIndex(
    ({ label }) =>
      label?.kind === "bucket" && result.metadata.buckets[label.index].kind === "primary",
  );
  const series = grid.series.map((item, index): SeriesDef => {
    const { measure } = item;
    const key = `s${index}`;
    const companion =
      plan.type === "bar" && !item.label ? companionShareColumn(result, measure) : undefined;
    const name = item.buckets
      ? overlayPeriodTitle(result, item.buckets)
      : item.label
        ? labelOf(item.label)
        : measure.title;
    const bucket = item.label?.kind === "bucket" ? item.label.index : undefined;
    const categoryPair =
      index === mainSeries
        ? result.metadata.comparison_pairs?.find(
            (pair) =>
              pair.primary_bucket === bucket &&
              result.metadata.buckets[pair.comparison_bucket]?.kind === "comparison",
          )
        : undefined;
    const series: SeriesDef = {
      key,
      name:
        index === 1 &&
        item.buckets &&
        firstBuckets &&
        name === overlayPeriodTitle(result, firstBuckets)
          ? `${name}（对照）`
          : name,
      column: measure.key,
      format: measure.format ?? "number",
      decimals: measure.decimals,
      axis: item.axis,
      mark: item.mark,
      color: bucket === undefined ? item.color : SERIES_COLORS[index === mainSeries ? 0 : 1],
      ...((item.buckets
        ? index > 0
        : bucket !== undefined && result.metadata.buckets[bucket].kind === "comparison") && {
        baseline: true,
      }),
    };
    const shareValues = rows.map((row, position) => {
      // Unsplit series share one source row per category. Split and overlay series have independent source rows.
      const source = grid.sources[position]?.[item.label || item.buckets ? index : 0];
      const raw = source === undefined ? undefined : result.rows[source];
      const value = resultNumber(raw?.[measure.key]);
      row[key] = value;
      if (source !== undefined && value !== null && measure.drilldown_available === true) {
        sourceRows[position].series ??= {};
        sourceRows[position].series[key] = source;
      }
      const pair =
        index === 0 && item.buckets && overlayBaseline
          ? { primary_bucket: item.buckets[position], comparison_bucket: overlayBaseline[position] }
          : categoryPair;
      if (source !== undefined && pair) {
        const delta = deltas.at(pair, source, measure.key, false);
        if (delta) {
          series.comparison ??= {
            key: `comparison_${key}`,
            format: delta.format,
            decimals: delta.decimals,
          };
          row[series.comparison.key] = delta.value;
        }
      }
      return value === null || !companion ? null : resultNumber(raw?.[companion.key]);
    });
    if (companion && shareValues.some((value) => value !== null)) {
      series.share = {
        values: shareValues,
        ...(grid.series.length === 1 && { title: companion.title }),
      };
    }
    return series;
  });
  // 排名布局的总计行只取服务端重算的总体行，前端不做汇总。
  const summary = result.summary_rows.length === 1 ? result.summary_rows[0] : undefined;
  const total =
    summary && grid.series.length === 1 ? resultNumber(summary[grid.series[0].measure.key]) : null;
  const input = {
    categories,
    rows,
    sourceRows,
    series,
    mainSeries: mainSeries < 0 ? undefined : mainSeries,
    valueLabels: grid.valueLabels,
  };
  return plan.type === "line"
    ? buildCartesianChart({ ...input, form: "line", markLatest: true })
    : plan.vertical
      ? buildCartesianChart({ ...input, form: "bar", stacked: plan.stacked })
      : buildHorizontalBarChart({
          ...input,
          stacked: plan.stacked,
          format: series[0]?.format ?? "number",
          ...(categoryTitle === undefined ? {} : { categoryTitle }),
          ...(total === null ? {} : { total }),
        });
}
