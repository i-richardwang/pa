import type {
  Bucket,
  ColumnMetadata,
  QueryResult,
  ResultRow,
  TableComparisonGroup,
} from "@pa/semantic";
import type { Cell } from "../components/ViewModels.ts";
import { cellLabel, isBlankCell, periodLabel, toCell } from "./format.ts";

const YEAR_MONTH_PATTERN = /^\d{4}-\d{2}$/;

function isFullYearBucket(bucket: Bucket): boolean {
  return (
    YEAR_MONTH_PATTERN.test(bucket.from) &&
    YEAR_MONTH_PATTERN.test(bucket.to) &&
    bucket.from.slice(0, 4) === bucket.to.slice(0, 4) &&
    bucket.from.endsWith("-01") &&
    bucket.to.endsWith("-12") &&
    !bucket.observation?.occurrence
  );
}

export function buildLabelColumnMap(result: QueryResult): Map<string, ColumnMetadata> {
  const map = new Map<string, ColumnMetadata>();
  for (const column of result.columns) {
    if (column.role === "dimension" && column.label_for) {
      map.set(column.label_for, column);
    }
  }
  return map;
}

export function resolveDimensionDisplay(
  row: ResultRow,
  dimKey: string,
  labelCol?: ColumnMetadata,
): { display: Cell; label: string } {
  const raw = toCell(row[dimKey]);
  const labelCell = labelCol ? toCell(row[labelCol.key]) : null;
  const display = !isBlankCell(labelCell) ? labelCell : raw;
  return {
    display,
    label: cellLabel(display),
  };
}

export function formatBucketLabels(buckets: readonly Bucket[]): string[] {
  const waveCounts = new Map<string, number>();
  for (const bucket of buckets) {
    const occ = bucket.observation?.occurrence;
    if (occ) {
      const name = occ.title || occ.date;
      waveCounts.set(name, (waveCounts.get(name) ?? 0) + 1);
    }
  }

  const baseLabels = buckets.map((bucket) => {
    const occ = bucket.observation?.occurrence;
    let label: string;
    if (occ) {
      const name = occ.title || occ.date;
      label = (waveCounts.get(name) ?? 0) > 1 ? `${name} · ${occ.date}` : name;
    } else if (isFullYearBucket(bucket)) {
      label = `${bucket.from.slice(0, 4)}年`;
    } else {
      label = periodLabel(bucket);
    }
    if (bucket.observation?.status === "no_release" && !occ) {
      label = `${label}（未投放）`;
    } else if (bucket.observation?.status === "not_observed") {
      label = `${label}（未观测）`;
    }
    return label;
  });

  const labelCounts = new Map<string, number>();
  for (const label of baseLabels) {
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return baseLabels.map((label, index) => {
    if ((labelCounts.get(label) ?? 0) > 1 && buckets[index]?.kind === "comparison") {
      return `${label}（对照）`;
    }
    return label;
  });
}

type Delta = NonNullable<QueryResult["comparison_deltas"]>[number];
type Pair = Pick<Delta, "primary_bucket" | "comparison_bucket">;

export function comparisonDeltaIndex(result: QueryResult) {
  const pairKey = (pair: Pair, column: string) =>
    JSON.stringify([pair.primary_bucket, pair.comparison_bucket, column]);
  const rowKey = (pair: Pair, row: number, column: string, summary: boolean) =>
    JSON.stringify([pair.primary_bucket, pair.comparison_bucket, row, column, summary]);
  const formats = new Map<string, Delta>();
  const values = new Map<string, Delta>();
  for (const delta of result.comparison_deltas ?? []) {
    formats.set(pairKey(delta, delta.column), delta);
    values.set(rowKey(delta, delta.row, delta.column, delta.summary), delta);
  }
  return {
    at: (pair: Pair, row: number, column: string, summary: boolean) =>
      values.get(rowKey(pair, row, column, summary)),
    format(group: TableComparisonGroup, column: string) {
      for (const pair of group.pairs.values()) {
        const format = formats.get(pairKey(pair, column));
        if (format) return format;
      }
      return undefined;
    },
  };
}
