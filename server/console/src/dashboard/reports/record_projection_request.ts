import type { ViewBlock } from "@payload";

type ResultTimeBucket = NonNullable<ViewBlock["time"]>["buckets"][number];

function rowTimeKey(view: ViewBlock, row: number): { year: number; month?: number } | null {
  const valueAt = (column: string) => {
    const index = view.columns.indexOf(column);
    return index >= 0 ? Number(view.rows[row]?.[index]) : Number.NaN;
  };
  const year = valueAt("year");
  const month = valueAt("month");
  if (!Number.isInteger(year)) return null;
  return Number.isInteger(month) ? { year, month } : { year };
}

function bucketOfRow(view: ViewBlock, buckets: ResultTimeBucket[], row: number) {
  const key = rowTimeKey(view, row);
  const matching = buckets.filter((bucket) =>
    key === null
      ? bucket.key === null
      : bucket.key?.year === key.year && bucket.key?.month === key.month,
  );
  return matching.length === 1 ? matching[0] : null;
}

export function recordProjectionTimeCoordinate(
  view: ViewBlock,
  row: number,
  override?: { from: string; to: string },
) {
  if (override) return override;
  const bucket = view.time ? bucketOfRow(view, view.time.buckets, row) : null;
  return bucket ? { from: bucket.from, to: bucket.to } : null;
}

export function recordProjectionCoordinates(
  view: ViewBlock,
  row: number,
  dimensions: Record<string, { dimension_id: string }>,
) {
  return Object.entries(dimensions).flatMap(([column, dimension]) => {
    const index = view.columns.indexOf(column);
    const value = index >= 0 ? view.rows[row]?.[index] : undefined;
    return value === undefined ? [] : [{ dimension_id: dimension.dimension_id, value }];
  });
}
