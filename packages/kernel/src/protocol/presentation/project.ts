import type { KernelCell, KernelRow, OutputColumn, Scalar } from "../types.ts";
import {
  cellGroupId,
  hasAnyReading,
  hasNumericValue,
  numericCell,
  rowCategoryLabel,
  trendGroupLabel,
  UNGROUPED_TREND_LABEL,
  type ResultProfile,
} from "./profile.ts";
import {
  comparisonDeltaKey,
  comparisonRowKey,
  DEFAULT_TOP_CATEGORIES,
  DEFAULT_TREND_SERIES,
  MAX_TREND_SERIES,
  type PresentationPayload,
  type ResolvedPlot,
  type ResolvePresentationOptions,
} from "./spec.ts";

export type PresentationDelta = NonNullable<
  NonNullable<PresentationPayload["comparison"]>["deltas"]
>[number];

export interface DeltaRowIndex<D extends PresentationDelta = PresentationDelta> {
  /** Whether row-keyed deltas are available (vs overall/unkeyed comparison fallback). */
  readonly keyed: boolean;
  /** Returns the delta entry for `(row, measureKey)`, skipping suppressed cells on `row`. */
  lookup: (row: KernelRow, measureKey: string) => D | undefined;
  /** Returns numeric `diff` for `(row, measureKey)` when row-keyed deltas exist. */
  diffOf: (row: KernelRow, measureKey: string) => number | null;
  /** True when at least one row in `payload` has a non-null delta reading for `measureKey`. */
  hasReading: (measureKey: string) => boolean;
}

/**
 * Lazily indexes comparison deltas once per payload and caches row key strings per row reference,
 * so sorting, window projection, delta toggle checks, and chart rendering share a single pass.
 */
export function createDeltaIndex<D extends PresentationDelta = PresentationDelta>(
  payload: Pick<PresentationPayload, "columns" | "rows"> & {
    comparison?: { deltas?: readonly D[] };
  },
): DeltaRowIndex<D> {
  const deltas = payload.comparison?.deltas;
  let built = false;
  let keyed = false;
  let rawDims: string[] = [];
  let clockKey: string | undefined;
  let byRowKey: Map<string, Map<string, D>> | null = null;
  const rowKeyCache = new WeakMap<KernelRow, string | null>();
  const readingCache = new Map<string, boolean>();

  const ensureBuilt = () => {
    if (built) return;
    built = true;
    if (!deltas) return;
    rawDims = payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
    clockKey = payload.columns.find((c) => c.role === "clock")?.key;
    let keyedCount = 0;
    const map = new Map<string, Map<string, D>>();
    for (const d of deltas) {
      if (d.key_values === undefined) continue;
      keyedCount++;
      const key = comparisonDeltaKey(rawDims, clockKey, d.key_values, d.clock_label);
      let paired = map.get(key);
      if (!paired) {
        paired = new Map<string, D>();
        map.set(key, paired);
      }
      paired.set(d.measure_key, d);
    }
    keyed = keyedCount > 0 || deltas.length === 0;
    byRowKey = map;
  };

  const rowKeyOf = (row: KernelRow): string | null => {
    const cached = rowKeyCache.get(row);
    if (cached !== undefined) return cached;
    const key = comparisonRowKey(rawDims, clockKey, row) ?? null;
    rowKeyCache.set(row, key);
    return key;
  };

  const lookup = (row: KernelRow, measureKey: string): D | undefined => {
    if (row[measureKey]?.suppressed) return undefined;
    ensureBuilt();
    if (!byRowKey) return undefined;
    const key = rowKeyOf(row);
    return key === null ? undefined : byRowKey.get(key)?.get(measureKey);
  };

  const diffOf = (row: KernelRow, measureKey: string): number | null => {
    ensureBuilt();
    if (!keyed || !byRowKey) return null;
    const key = rowKeyOf(row);
    if (key === null) return null;
    const diff = byRowKey.get(key)?.get(measureKey)?.diff;
    return typeof diff === "number" ? diff : null;
  };

  const hasReading = (measureKey: string): boolean => {
    const cached = readingCache.get(measureKey);
    if (cached !== undefined) return cached;
    ensureBuilt();
    let found = false;
    if (byRowKey && byRowKey.size > 0) {
      for (const row of payload.rows) {
        if (lookup(row, measureKey)?.diff != null) {
          found = true;
          break;
        }
      }
    }
    readingCache.set(measureKey, found);
    return found;
  };

  return {
    get keyed() {
      ensureBuilt();
      return keyed;
    },
    lookup,
    diffOf,
    hasReading,
  };
}

export type InsufficientDataReason = "empty" | "no_readings" | "one_clock";

export interface ProjectedTrendGroup {
  key: string;
  label: string;
  raw: Scalar;
  suppressed: boolean;
}

export interface ProjectedSeriesOption {
  key: string;
  label: string;
}

export type ProjectedPlot =
  | {
      kind: "trend";
      clocks: string[];
      rowByClock: (number | undefined)[];
      populatedClocks: number;
      undrawable?: InsufficientDataReason;
    }
  | {
      kind: "grouped_trend";
      clocks: string[];
      groups: ProjectedTrendGroup[];
      rowsByGroup: (number | undefined)[][];
      populatedClocks: number;
      crowded: boolean;
      allSeriesOptions: ProjectedSeriesOption[];
      selectedSeriesKeys: string[];
      undrawable?: InsufficientDataReason;
    }
  | {
      kind: "categorical";
      orderedIndices: number[];
      visibleIndices: number[];
      truncated: boolean;
      totalCategories: number;
      shownCategories: number;
      rankedByDelta: boolean;
      undrawable?: "empty" | "no_readings";
      hiddenReadings?: boolean;
    }
  | {
      kind: "matrix";
      rowDim: OutputColumn;
      colDim: OutputColumn;
      undrawable?: "empty" | "no_readings";
    };

function descendingNum(a: number | null | undefined, b: number | null | undefined): number {
  return a == null || b == null ? Number(a == null) - Number(b == null) : b - a;
}

function compareByDeclared(declared: readonly string[], aLabel: string, bLabel: string): number {
  const rankA = declared.indexOf(aLabel);
  const rankB = declared.indexOf(bLabel);
  const knownA = rankA >= 0;
  const knownB = rankB >= 0;
  if (!knownA && !knownB) return 0;
  if (!knownA) return 1;
  if (!knownB) return -1;
  return rankA - rankB;
}

function compareDateCell(a: KernelCell | undefined, b: KernelCell | undefined): number {
  const av = a && !a.suppressed && typeof a.value === "string" ? a.value : null;
  const bv = b && !b.suppressed && typeof b.value === "string" ? b.value : null;
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;
  const at = Date.parse(av);
  const bt = Date.parse(bv);
  if (!Number.isNaN(at) && !Number.isNaN(bt) && at !== bt) return at - bt;
  return av.localeCompare(bv);
}

function compareNumberCell(a: KernelCell | undefined, b: KernelCell | undefined): number {
  const av = numericCell(a);
  const bv = numericCell(b);
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;
  return av - bv;
}

/**
 * Full trend clock axis preserving `meta.clock_points` order plus any extra row clocks, so
 * missing-row intermediate periods remain explicit gaps rather than being silently spliced out.
 */
export function orderedTrendClocks(
  rows: readonly KernelRow[],
  clockKey: string,
  clockPoints: readonly string[] = [],
): string[] {
  const seen = new Set<string>(clockPoints);
  const extras: string[] = [];
  for (const row of rows) {
    const cell = row[clockKey];
    if (cell && !cell.suppressed && typeof cell.value === "string" && !seen.has(cell.value)) {
      seen.add(cell.value);
      extras.push(cell.value);
    }
  }
  return [...new Set([...clockPoints, ...extras])];
}

interface InternalTrendGroup extends ProjectedTrendGroup {
  rawLabel: string;
}

function orderedTrendGroups(
  rows: readonly KernelRow[],
  clockCol: Pick<OutputColumn, "key">,
  dim: Pick<OutputColumn, "key" | "ordered_values">,
  measureKey: string,
  clockPoints: readonly string[] = [],
): InternalTrendGroup[] {
  const clocks = orderedTrendClocks(rows, clockCol.key, clockPoints);
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));

  const rawGroups = new Map<string, InternalTrendGroup>();
  const latestByGroup = new Map<string, { clockPos: number; value: number }>();

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const cell = row[dim.key];
    const key = cellGroupId(cell, r);
    if (!rawGroups.has(key)) {
      const rawLabel = trendGroupLabel(cell);
      rawGroups.set(key, {
        key,
        label: rawLabel,
        rawLabel,
        raw: cell?.suppressed ? null : (cell?.value ?? null),
        suppressed: Boolean(cell?.suppressed),
      });
    }
    const clk = row[clockCol.key]?.value;
    const clockPos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    const value = numericCell(row[measureKey]);
    if (clockPos !== undefined && value !== null) {
      const prev = latestByGroup.get(key);
      if (!prev || clockPos >= prev.clockPos) latestByGroup.set(key, { clockPos, value });
    }
  }

  const unordered = [...rawGroups.values()];
  const hasWordedUnclassified = unordered.some(
    (g) => !g.suppressed && g.raw === UNGROUPED_TREND_LABEL,
  );
  const withDisplay = hasWordedUnclassified
    ? unordered.map((g) =>
        !g.suppressed && g.raw === null ? { ...g, label: `${g.rawLabel}（空值）` } : g,
      )
    : unordered;

  if (dim.ordered_values?.length) {
    const declared = dim.ordered_values;
    return withDisplay.toSorted((a, b) => compareByDeclared(declared, a.rawLabel, b.rawLabel));
  }
  if (withDisplay.length > MAX_TREND_SERIES) {
    return withDisplay.toSorted((a, b) => {
      const va = latestByGroup.get(a.key)?.value;
      const vb = latestByGroup.get(b.key)?.value;
      const byVal = descendingNum(va, vb);
      return byVal || a.label.localeCompare(b.label, "zh-CN");
    });
  }
  return withDisplay;
}

function pickTrendGroupKeys(
  allGroups: readonly InternalTrendGroup[],
  selectedSeries?: readonly string[],
): string[] {
  const defaultKeys =
    allGroups.length <= MAX_TREND_SERIES
      ? allGroups.map((g) => g.key)
      : allGroups
          .filter((g) => !g.suppressed)
          .slice(0, DEFAULT_TREND_SERIES)
          .map((g) => g.key);
  if (!selectedSeries?.length || allGroups.length <= MAX_TREND_SERIES) return defaultKeys;

  const byKey = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const g of allGroups) {
    if (g.suppressed) continue;
    byKey.set(g.key, g.key);
    if (!byName.has(g.label)) byName.set(g.label, g.key);
    if (!byName.has(g.rawLabel)) byName.set(g.rawLabel, g.key);
  }
  const picked = [
    ...new Set(
      selectedSeries.flatMap((token) => {
        const key = byKey.get(token) ?? byName.get(token);
        return key ? [key] : [];
      }),
    ),
  ].slice(0, MAX_TREND_SERIES);
  return picked.length > 0 ? picked : defaultKeys;
}

/**
 * Active group keys for a grouped time-series trend: respects explicit `selectedSeries` keys
 * (or display names, capped at `MAX_TREND_SERIES`) when crowded, otherwise returns all groups
 * (up to `MAX_TREND_SERIES`) or the first `DEFAULT_TREND_SERIES` non-suppressed groups ordered by
 * `dim.ordered_values` / latest reading.
 */
export function selectTrendGroupKeys(
  rows: readonly KernelRow[],
  clockCol: Pick<OutputColumn, "key">,
  dim: Pick<OutputColumn, "key" | "ordered_values">,
  measureKey: string,
  clockPoints: readonly string[] = [],
  selectedSeries?: readonly string[],
): string[] {
  const allGroups = orderedTrendGroups(rows, clockCol, dim, measureKey, clockPoints);
  return pickTrendGroupKeys(allGroups, selectedSeries);
}

/**
 * Row-level delta lookup for one measure. Returns `undefined` only when a minimal fixture omits
 * `key_values` on non-empty delta entries, letting callers fall back to measure-level presence.
 */
export function buildDeltaLookup(
  payload: Pick<PresentationPayload, "columns" | "comparison">,
  measureKey: string,
): ((row: KernelRow) => number | null) | undefined {
  const deltas = payload.comparison?.deltas;
  if (!deltas) return undefined;
  const keyed = deltas.filter((d) => d.key_values !== undefined);
  if (keyed.length === 0 && deltas.length > 0) return undefined;
  const rawDims = payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
  const clockKey = payload.columns.find((c) => c.role === "clock")?.key;
  const byRowKey = new Map<string, number>();
  for (const d of keyed) {
    if (d.measure_key !== measureKey || typeof d.diff !== "number") continue;
    byRowKey.set(comparisonDeltaKey(rawDims, clockKey, d.key_values!, d.clock_label), d.diff);
  }
  return (row: KernelRow) => {
    const key = comparisonRowKey(rawDims, clockKey, row);
    return key === undefined ? null : (byRowKey.get(key) ?? null);
  };
}

/**
 * Single source of truth for categorical row ordering.
 * - Explicit `view_spec.sort` is always honored verbatim (switching bar/line never alters order).
 * - Unsorted `rank(delta)` orders by `|diff|` desc, then `diff` desc, then label.
 * - Unsorted single-dimension with natural order (`date`, `ordered`, `numeric`) orders ascending.
 * - Unsorted nominal/composite `rank` orders by measure value desc; `series` keeps query row order.
 */
export function orderCategoryRowIndices(
  payload: Pick<PresentationPayload, "columns" | "rows" | "view_spec" | "comparison">,
  dims: readonly OutputColumn[],
  plot: Extract<ResolvedPlot, { kind: "rank" | "series" }>,
  deltaIndex?: DeltaRowIndex,
): number[] {
  const indices = payload.rows.map((_, i) => i);
  if (payload.view_spec.sort?.length) return indices;

  const labels = indices.map((i) => rowCategoryLabel(payload.rows[i]!, dims));
  const byLabel = (a: number, b: number) => labels[a]!.localeCompare(labels[b]!, "zh-CN");

  if (plot.kind === "rank" && plot.value === "delta" && payload.comparison?.comparable) {
    const idx = deltaIndex ?? createDeltaIndex(payload);
    if (payload.comparison.deltas !== undefined && idx.keyed) {
      const diffs = payload.rows.map((r) => idx.diffOf(r, plot.measure));
      const absDiff = (i: number) => (diffs[i] == null ? null : Math.abs(diffs[i]!));
      return indices.toSorted(
        (a, b) =>
          descendingNum(absDiff(a), absDiff(b)) ||
          descendingNum(diffs[a], diffs[b]) ||
          byLabel(a, b),
      );
    }
  }

  if (dims.length === 1) {
    const singleDim = dims[0]!;
    if (singleDim.scalar === "date" || singleDim.scalar === "timestamp") {
      return indices.toSorted((a, b) =>
        compareDateCell(payload.rows[a]![singleDim.key], payload.rows[b]![singleDim.key]),
      );
    }
    if (singleDim.ordered_values?.length) {
      const declared = singleDim.ordered_values;
      return indices.toSorted((a, b) => compareByDeclared(declared, labels[a]!, labels[b]!));
    }
    if (singleDim.scalar === "number") {
      return indices.toSorted((a, b) =>
        compareNumberCell(payload.rows[a]![singleDim.key], payload.rows[b]![singleDim.key]),
      );
    }
  }

  if (plot.kind === "rank") {
    return indices.toSorted(
      (a, b) =>
        descendingNum(
          numericCell(payload.rows[a]![plot.measure]),
          numericCell(payload.rows[b]![plot.measure]),
        ) || byLabel(a, b),
    );
  }

  return indices;
}

/** Projects a validated `ResolvedPlot` onto `payload` in one pass for both validation and rendering. */
export function projectPlot(
  profile: ResultProfile,
  payload: PresentationPayload,
  plot: ResolvedPlot,
  options?: ResolvePresentationOptions,
  deltaIndex?: DeltaRowIndex,
): ProjectedPlot {
  if (plot.kind === "matrix") {
    const rowDim = profile.dimensions[0]!;
    const colDim = profile.dimensions[1]!;
    const undrawable =
      payload.rows.length === 0
        ? "empty"
        : hasAnyReading(payload.rows, [plot.measure])
          ? undefined
          : "no_readings";
    return {
      kind: "matrix",
      rowDim,
      colDim,
      ...(undrawable && { undrawable }),
    };
  }

  if (plot.kind === "series" && profile.isMultiClock && profile.clockColumn) {
    const clockKey = profile.clockColumn.key;
    const clocks = orderedTrendClocks(payload.rows, clockKey, payload.meta.clock_points);
    const clockIndex = new Map(clocks.map((c, i) => [c, i]));
    const keys = plot.layers.map((l) => l.measure);

    if (profile.dimensions.length === 0) {
      const rowByClock: (number | undefined)[] = clocks.map(() => undefined);
      const populated = new Set<number>();
      for (let r = 0; r < payload.rows.length; r++) {
        const row = payload.rows[r]!;
        const clk = row[clockKey];
        if (!clk || clk.suppressed || typeof clk.value !== "string") continue;
        const pos = clockIndex.get(clk.value);
        if (pos === undefined) continue;
        rowByClock[pos] = r;
        if (keys.some((k) => hasNumericValue(row[k]))) populated.add(pos);
      }
      const populatedClocks = populated.size;
      const undrawable: InsufficientDataReason | undefined =
        payload.rows.length === 0
          ? "empty"
          : populatedClocks === 0
            ? "no_readings"
            : populatedClocks < 2
              ? "one_clock"
              : undefined;
      return {
        kind: "trend",
        clocks,
        rowByClock,
        populatedClocks,
        ...(undrawable && { undrawable }),
      };
    }

    const dim = profile.dimensions[0]!;
    const measureKey = keys[0]!;
    const allGroups = orderedTrendGroups(
      payload.rows,
      profile.clockColumn,
      dim,
      measureKey,
      payload.meta.clock_points,
    );
    const crowded = allGroups.length > MAX_TREND_SERIES;
    const selectedSeriesKeys = pickTrendGroupKeys(allGroups, options?.selectedSeries);
    const groupByKey = new Map(allGroups.map((g) => [g.key, g]));
    const groups: ProjectedTrendGroup[] = selectedSeriesKeys.flatMap((key) => {
      const entry = groupByKey.get(key);
      return entry
        ? [{ key: entry.key, label: entry.label, raw: entry.raw, suppressed: entry.suppressed }]
        : [];
    });
    const allSeriesOptions: ProjectedSeriesOption[] = allGroups
      .filter((g) => !g.suppressed)
      .map((g) => ({ key: g.key, label: g.label }));

    const groupIndex = new Map(groups.map((g, i) => [g.key, i]));
    const rowsByGroup: (number | undefined)[][] = groups.map(() => clocks.map(() => undefined));
    const populated = new Set<number>();
    for (let r = 0; r < payload.rows.length; r++) {
      const row = payload.rows[r]!;
      const gKey = cellGroupId(row[dim.key], r);
      const g = groupIndex.get(gKey);
      if (g === undefined) continue;
      const clk = row[clockKey];
      if (!clk || clk.suppressed || typeof clk.value !== "string") continue;
      const pos = clockIndex.get(clk.value);
      if (pos === undefined) continue;
      rowsByGroup[g]![pos] = r;
      if (hasNumericValue(row[measureKey])) populated.add(pos);
    }
    const populatedClocks = populated.size;
    const undrawable: InsufficientDataReason | undefined =
      payload.rows.length === 0
        ? "empty"
        : populatedClocks === 0
          ? "no_readings"
          : populatedClocks < 2
            ? "one_clock"
            : undefined;
    return {
      kind: "grouped_trend",
      clocks,
      groups,
      rowsByGroup,
      populatedClocks,
      crowded,
      allSeriesOptions,
      selectedSeriesKeys,
      ...(undrawable && { undrawable }),
    };
  }

  const orderedIndices = orderCategoryRowIndices(payload, profile.dimensions, plot, deltaIndex);
  const truncated = !options?.showAllCategories && orderedIndices.length > DEFAULT_TOP_CATEGORIES;
  const visibleIndices = truncated
    ? orderedIndices.slice(0, DEFAULT_TOP_CATEGORIES)
    : orderedIndices;
  const totalCategories = orderedIndices.length;
  const shownCategories = visibleIndices.length;
  const rankedByDelta =
    plot.kind === "rank" && plot.value === "delta" && !payload.view_spec.sort?.length;

  let undrawable: "empty" | "no_readings" | undefined;
  let hiddenReadings: boolean | undefined;

  if (payload.rows.length === 0) {
    undrawable = "empty";
  } else if (plot.kind === "rank" && plot.value === "delta") {
    if (!profile.compared) {
      undrawable = "no_readings";
    } else if (payload.comparison?.deltas !== undefined) {
      const idx = deltaIndex ?? createDeltaIndex(payload);
      const windowHasDelta = idx.keyed
        ? visibleIndices.some((i) => idx.diffOf(payload.rows[i]!, plot.measure) !== null)
        : payload.comparison.deltas.some((d) => d.measure_key === plot.measure);
      if (!windowHasDelta) {
        undrawable = "no_readings";
        const anyDelta = idx.keyed
          ? payload.rows.some((r) => idx.diffOf(r, plot.measure) !== null)
          : payload.comparison.deltas.some((d) => d.measure_key === plot.measure);
        if (truncated && anyDelta) hiddenReadings = true;
      }
    }
  } else {
    const keys = plot.kind === "series" ? plot.layers.map((l) => l.measure) : [plot.measure];
    const windowHasReading = visibleIndices.some((i) =>
      keys.some((k) => hasNumericValue(payload.rows[i]![k])),
    );
    if (!windowHasReading) {
      undrawable = "no_readings";
      if (truncated && hasAnyReading(payload.rows, keys)) hiddenReadings = true;
    }
  }

  return {
    kind: "categorical",
    orderedIndices,
    visibleIndices,
    truncated,
    totalCategories,
    shownCategories,
    rankedByDelta,
    ...(undrawable && { undrawable }),
    ...(hiddenReadings && { hiddenReadings }),
  };
}
