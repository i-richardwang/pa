import type { Bucket, ColumnMetadata, QueryResult, ResultRow, Scalar } from "./query_result.ts";

export type ComparisonPair = NonNullable<QueryResult["metadata"]["comparison_pairs"]>[number];

export function resultDimensionKey(value: Scalar | undefined): string {
  if (value == null || (typeof value === "string" && value.trim() === "")) return '"blank"';
  const cell = typeof value === "boolean" ? String(value) : value;
  return JSON.stringify([typeof cell, cell]);
}

export function resultNumber(value: Scalar | undefined): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function rowBucketIndex(row: ResultRow, bucketCount: number): number | null {
  const index = resultNumber(row.bucket_idx);
  return index !== null && Number.isInteger(index) && index >= 0 && index < bucketCount
    ? index
    : null;
}

export function chronologicalBucketIndices(buckets: readonly Bucket[]): number[] {
  return buckets
    .map((_, index) => index)
    .sort((left, right) => {
      const a = buckets[left];
      const b = buckets[right];
      return (
        (a.observation?.occurrence?.date ?? a.from).localeCompare(
          b.observation?.occurrence?.date ?? b.from,
        ) ||
        a.to.localeCompare(b.to) ||
        left - right
      );
    });
}

export function comparisonPairs(
  result: QueryResult,
): ReadonlyMap<number, ReadonlyMap<number, ComparisonPair>> {
  const { buckets, comparison_pairs } = result.metadata;
  const byPrimary = new Map<number, Map<number, ComparisonPair>>();
  for (const pair of comparison_pairs ?? []) {
    if (!buckets[pair.primary_bucket] || !buckets[pair.comparison_bucket]) continue;
    let byBaseline = byPrimary.get(pair.primary_bucket);
    if (!byBaseline) {
      byBaseline = new Map();
      byPrimary.set(pair.primary_bucket, byBaseline);
    }
    byBaseline.set(pair.comparison_bucket, pair);
  }
  return byPrimary;
}

export function companionShareColumn(
  result: QueryResult,
  base: ColumnMetadata,
): ColumnMetadata | undefined {
  if (base.provenance && base.provenance.kind !== "metric") return undefined;
  const metric = base.provenance?.metric ?? base.metric;
  if (!metric) return undefined;

  const periodKey = (column: ColumnMetadata) =>
    JSON.stringify(
      Array.from(
        { length: Math.max(result.metadata.buckets.length, column.periods?.length ?? 0, 1) },
        (_, index) => {
          const bucket = result.metadata.buckets[index];
          const effective = column.periods?.[index];
          const range = effective?.evaluated ?? effective ?? column.period ?? bucket;
          const observation = effective?.observation ?? column.observation ?? bucket?.observation;
          return [range?.from, range?.to, observation?.status, observation?.occurrence?.id];
        },
      ),
    );
  const period = periodKey(base);
  const ambiguousBase = result.columns.some(
    (candidate) =>
      candidate.key !== base.key &&
      candidate.role === "measure" &&
      (!candidate.provenance || candidate.provenance.kind === "metric") &&
      (candidate.provenance?.metric ?? candidate.metric) === metric &&
      periodKey(candidate) === period,
  );
  if (ambiguousBase) return undefined;
  const matches = result.columns.filter(
    (candidate) =>
      candidate.role === "measure" &&
      candidate.provenance?.kind === "percent_of_total" &&
      candidate.provenance.metric === metric &&
      periodKey(candidate) === period,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
