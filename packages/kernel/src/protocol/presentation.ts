import { z } from "zod";
import { canonical, IdentSchema, type OrderSpec, type ValueUnit } from "./schema_primitives.ts";
import {
  own,
  type ExecutionMeta,
  type KernelCell,
  type KernelRow,
  type OutputColumn,
  type QuantityKind,
  type Scalar,
} from "./types.ts";

export const MAX_MULTI_MEASURES = 4;
export const MAX_VALUE_AXES = 2;
export const MAX_TREND_SERIES = 8;
export const DEFAULT_TREND_SERIES = 6;
export const DEFAULT_TOP_CATEGORIES = 15;
export const MAX_GROUPED_BAR_CATEGORIES = 12;
export const MAX_MATRIX_COLUMNS = 24;

const KPI_GRID_ROWS = 12;

export const SeriesMarkSchema = z.enum(["bar", "line"]);
export type SeriesMark = z.infer<typeof SeriesMarkSchema>;

export const PlotLayerSchema = z.strictObject({
  measure: IdentSchema,
  mark: SeriesMarkSchema.optional(),
});
export type PlotLayer = z.infer<typeof PlotLayerSchema>;

export const PlotSpecSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("series"),
    layers: z
      .array(PlotLayerSchema)
      .min(1)
      .refine(
        (layers) => new Set(layers.map((l) => l.measure)).size === layers.length,
        "同一指标不能在同一图表中重复指定",
      ),
  }),
  z.strictObject({
    kind: z.literal("rank"),
    measure: IdentSchema,
    value: z.enum(["current", "delta"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("matrix"),
    measure: IdentSchema,
  }),
]);
export type PlotSpec = z.infer<typeof PlotSpecSchema>;

export const DefaultViewSchema = z.enum(["auto", "chart", "table", "kpi"]);
export type DefaultView = z.infer<typeof DefaultViewSchema>;

/**
 * How a view asks to be shown; what it leaves out, the result decides. Display hints are advisory:
 * one this build does not know is dropped, never rejected.
 */
export const ViewPresentationSchema = z.object({
  default_view: DefaultViewSchema.optional(),
  plot: PlotSpecSchema.optional(),
  /** 旧版单指标焦点，保留兼容已存视图与历史记录。 */
  measure: IdentSchema.optional(),
});
export type ViewPresentation = z.infer<typeof ViewPresentationSchema>;

/** Strict request-side presentation schema: rejects unknown keys and ambiguous plot+measure. */
export const PresentationInputSchema = z
  .strictObject({
    default_view: DefaultViewSchema.optional(),
    plot: PlotSpecSchema.optional(),
    measure: IdentSchema.optional(),
  })
  .refine((p) => !(p.plot && p.measure), "plot 与旧字段 measure 不能同时指定");
export type PresentationInput = z.infer<typeof PresentationInputSchema>;

/** What a view asks to open in; nothing where it leaves that to the result. */
export const openingView = ({ default_view = "auto", plot, measure }: ViewPresentation = {}) =>
  default_view !== "auto" ? default_view : plot || measure ? "chart" : undefined;

/** Measure column keys referenced by `presentation`, deduplicated in declared order. */
export function presentationMeasures(presentation?: ViewPresentation): string[] {
  if (!presentation) return [];
  const keys: string[] = [];
  if (presentation.plot) {
    if (presentation.plot.kind === "series") {
      for (const layer of presentation.plot.layers) keys.push(layer.measure);
    } else {
      keys.push(presentation.plot.measure);
    }
  }
  if (presentation.measure) keys.push(presentation.measure);
  return [...new Set(keys)];
}

export function normalizePresentation(p?: ViewPresentation): ViewPresentation | undefined {
  if (!p) return undefined;
  const out: ViewPresentation = {};
  if (p.default_view && p.default_view !== "auto") out.default_view = p.default_view;
  if (p.plot) {
    if (p.plot.kind === "series") {
      out.plot = {
        kind: "series",
        layers: p.plot.layers.map((l) =>
          l.mark ? { measure: l.measure, mark: l.mark } : { measure: l.measure },
        ),
      };
    } else if (p.plot.kind === "rank") {
      out.plot =
        p.plot.value && p.plot.value !== "current"
          ? { kind: "rank", measure: p.plot.measure, value: p.plot.value }
          : { kind: "rank", measure: p.plot.measure };
    } else {
      out.plot = { kind: "matrix", measure: p.plot.measure };
    }
  }
  if (p.measure) out.measure = p.measure;
  return Object.keys(out).length ? out : undefined;
}

export function samePresentation(a?: ViewPresentation, b?: ViewPresentation): boolean {
  return (
    canonical(normalizePresentation(a) ?? null) === canonical(normalizePresentation(b) ?? null)
  );
}

export function quantitiesCompatible(a?: QuantityKind, b?: QuantityKind): boolean {
  if (a === b) return true;
  if (a && b) return false;
  const known = a ?? b;
  return known !== "rate" && known !== "duration" && known !== "ordinal";
}

export type AxisMeasure = Pick<OutputColumn, "quantity" | "value_unit">;

/**
 * A single tick formatter serves the whole axis. Within each unit and scale, an unknown quantity
 * can join the first compatible one, but must never connect two incompatible quantities.
 */
function measureUnits(measures: readonly AxisMeasure[]): string[] {
  const shared = new Map<string, QuantityKind>();
  const units = measures.map(({ value_unit: unit, quantity }) => {
    const key = canonical(unit ?? null);
    if (quantity && quantitiesCompatible(undefined, quantity) && !shared.has(key))
      shared.set(key, quantity);
    return key;
  });
  return units.map((key, i) => `${key}:${measures[i]!.quantity ?? shared.get(key)}`);
}

/** Axis of each measure, for at most two units: the first unit takes the primary axis. */
export function assignAxes(measures: readonly AxisMeasure[]): (0 | 1)[] {
  const units = measureUnits(measures);
  return units.map((unit) => (unit === units[0] ? 0 : 1));
}

/** Number of units that cannot share an axis; more than two cannot be drawn together. */
export function unitCount(measures: readonly AxisMeasure[]): number {
  return new Set(measureUnits(measures)).size;
}

/** Whether several measures are drawn together, or one at a time behind a measure picker. */
export function plotsTogether(measures: readonly AxisMeasure[], compared: boolean): boolean {
  return (
    !compared &&
    measures.length > 1 &&
    measures.length <= MAX_MULTI_MEASURES &&
    unitCount(measures) <= MAX_VALUE_AXES
  );
}

/** Whether appending `candidate` to `selected` stays within the multi-measure and axis limits. */
export function measureAxisCompatible(
  selected: readonly AxisMeasure[],
  candidate: AxisMeasure,
): boolean {
  const next = [...selected, candidate];
  return next.length <= MAX_MULTI_MEASURES && unitCount(next) <= MAX_VALUE_AXES;
}

export function plottableMeasures(columns: readonly OutputColumn[]): OutputColumn[] {
  return columns.filter((c) => c.role === "measure" && c.scalar === "number");
}

export function isOrderedDimension(col: Pick<OutputColumn, "ordered_values">): boolean {
  return Boolean(col.ordered_values?.length);
}

/** Printable ASCII without spaces: what identifiers are written in, and names seldom are. */
const CODE_RE = /^[!-~]+$/;

/** Whether `code` spells, one for one, the groups `name` puts in words. */
export function isCodeColumnFor(
  rows: readonly KernelRow[],
  code: OutputColumn,
  name: OutputColumn,
): boolean {
  if (code.scalar !== "string" || name.scalar !== "string") return false;
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();
  let worded = false;
  for (const row of rows) {
    const [from, to] = [row[code.key], row[name.key]];
    if (from?.suppressed || to?.suppressed) return false;
    const [key, words] = [from?.value, to?.value];
    if (typeof key !== "string" || typeof words !== "string" || !CODE_RE.test(key)) return false;
    if ((byCode.get(key) ?? words) !== words || (byName.get(words) ?? key) !== key) return false;
    byCode.set(key, words);
    byName.set(words, key);
    worded ||= !CODE_RE.test(words);
  }
  return worded;
}

const CODE_SUFFIX_RE = /^(.+)_(?:id|code)$/;

/**
 * When a result has 0 rows (no data to prove a 1:1 bijection), recognize obvious identifier/label
 * pairs by column key convention (e.g. `department_id` + `department_name`, `dept_code` + `dept`).
 */
function isCodeColumnBySchema(code: OutputColumn, name: OutputColumn): boolean {
  if (code.scalar !== "string" || name.scalar !== "string") return false;
  const match = CODE_SUFFIX_RE.exec(code.key);
  if (!match) return false;
  const stem = match[1]!;
  return name.key === `${stem}_name` || name.key === stem;
}

/**
 * Dimensions carrying distinct categorical meaning, dropping columns that are strictly a 1:1
 * ASCII code for another worded dimension column in `rows` (or matching `*_id` / `*_code` schema
 * pairing when `rows` is empty).
 */
export function semanticDimensions(
  columns: readonly OutputColumn[],
  rows: readonly KernelRow[],
): OutputColumn[] {
  const dims = columns.filter((c) => c.role === "dimension");
  if (dims.length <= 1) return dims;
  const codeCols = new Set<OutputColumn>();
  if (rows.length === 0) {
    for (const dim of dims) {
      if (
        dims.some(
          (other) => other !== dim && !codeCols.has(other) && isCodeColumnBySchema(dim, other),
        )
      ) {
        codeCols.add(dim);
      }
    }
  } else {
    for (const dim of dims) {
      if (
        dims.some(
          (other) => other !== dim && !codeCols.has(other) && isCodeColumnFor(rows, dim, other),
        )
      ) {
        codeCols.add(dim);
      }
    }
  }
  const kept = dims.filter((d) => !codeCols.has(d));
  return kept.length ? kept : dims;
}

function cellGroupId(cell: KernelCell | undefined, rowIndex: number): string {
  if (cell?.suppressed) return `row:${rowIndex}`;
  const value = cell?.value ?? null;
  return `${typeof value}:${value}`;
}

/** Composite category identity across one or more dimension columns; suppressed cells stay distinct. */
export function compositeCategoryKey(
  row: KernelRow,
  dims: readonly OutputColumn[],
  rowIndex: number,
): string {
  if (dims.length === 1) return cellGroupId(row[dims[0]!.key], rowIndex);
  return JSON.stringify(dims.map((d) => cellGroupId(row[d.key], rowIndex)));
}

export function hasUniqueCategories(
  rows: readonly KernelRow[],
  dims: readonly OutputColumn[],
): boolean {
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const key = compositeCategoryKey(rows[i]!, dims, i);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** Whether `payload` has a multi-clock time-series structure (single source of truth across backend and UI). */
export function isMultiClockStructure(
  payload: Pick<PresentationPayload, "columns" | "rows" | "meta">,
): boolean {
  const clockCol = payload.columns.find((c) => c.role === "clock");
  if (!clockCol) return false;
  const dims = semanticDimensions(payload.columns, payload.rows);
  const rowClocks = new Set(
    payload.rows
      .map((r) => r[clockCol.key])
      .filter((c) => c && !c.suppressed && c.value != null)
      .map((c) => String(c!.value)),
  ).size;
  return rowClocks > 1 || payload.meta.clock_points.length > 1 || dims.length === 0;
}

/**
 * Whether every row maps to a distinct trend coordinate:
 * - ungrouped (`dims.length === 0`): unique clock value per row;
 * - single-dimension grouped (`dims.length === 1`): unique `(groupId, clock)` per row, keeping
 *   suppressed cells distinct by row index.
 */
export function hasUniqueTrendCoordinates(
  rows: readonly KernelRow[],
  clockCol: Pick<OutputColumn, "key">,
  dims: readonly OutputColumn[],
): boolean {
  if (dims.length > 1) return false;
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const clk = row[clockCol.key];
    if (!clk || clk.suppressed || typeof clk.value !== "string") continue;
    const coord =
      dims.length === 0
        ? clk.value
        : JSON.stringify([cellGroupId(row[dims[0]!.key], i), clk.value]);
    if (seen.has(coord)) return false;
    seen.add(coord);
  }
  return true;
}

const UNGROUPED_TREND_LABEL = "未分类";

function trendGroupLabel(cell: KernelCell | undefined): string {
  if (cell?.suppressed) return "已隐藏";
  if (!cell || cell.value === null || cell.value === undefined) return UNGROUPED_TREND_LABEL;
  if (typeof cell.value === "boolean") return cell.value ? "是" : "否";
  return String(cell.value);
}

interface TrendGroupEntry {
  key: string;
  label: string;
  suppressed: boolean;
}

function orderedTrendGroups(
  rows: readonly KernelRow[],
  clockCol: Pick<OutputColumn, "key">,
  dim: Pick<OutputColumn, "key" | "ordered_values">,
  measureKey: string,
  clockPoints: readonly string[] = [],
): TrendGroupEntry[] {
  const presentClocks = new Set<string>();
  for (const row of rows) {
    const raw = row[clockCol.key]?.value;
    if (typeof raw === "string") presentClocks.add(raw);
  }
  const clocks = [...new Set([...clockPoints, ...presentClocks])].filter((c) =>
    presentClocks.has(c),
  );
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));

  const rawGroups = new Map<string, TrendGroupEntry>();
  const latestByGroup = new Map<string, { clockPos: number; value: number }>();

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const cell = row[dim.key];
    const key = cellGroupId(cell, r);
    if (!rawGroups.has(key)) {
      rawGroups.set(key, {
        key,
        label: trendGroupLabel(cell),
        suppressed: Boolean(cell?.suppressed),
      });
    }
    const clk = row[clockCol.key]?.value;
    const clockPos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    const mCell = row[measureKey];
    const value =
      mCell && !mCell.suppressed && typeof mCell.value === "number" && Number.isFinite(mCell.value)
        ? mCell.value
        : null;
    if (clockPos !== undefined && value !== null) {
      const prev = latestByGroup.get(key);
      if (!prev || clockPos >= prev.clockPos) latestByGroup.set(key, { clockPos, value });
    }
  }

  const unordered = [...rawGroups.values()];
  if (dim.ordered_values?.length) {
    const declared = dim.ordered_values;
    return unordered.toSorted((a, b) => {
      const rankA = declared.indexOf(a.label);
      const rankB = declared.indexOf(b.label);
      return (rankA >= 0 ? rankA : declared.length) - (rankB >= 0 ? rankB : declared.length);
    });
  }
  if (unordered.length > MAX_TREND_SERIES) {
    return unordered.toSorted((a, b) => {
      const va = latestByGroup.get(a.key)?.value;
      const vb = latestByGroup.get(b.key)?.value;
      const byVal = va == null || vb == null ? Number(va == null) - Number(vb == null) : vb - va;
      return byVal || a.label.localeCompare(b.label, "zh-CN");
    });
  }
  return unordered;
}

/**
 * Active group keys for a grouped time-series trend, matching `compileGroupedTrend`: respects
 * explicit `selectedSeries` keys (or legacy display names, capped at `MAX_TREND_SERIES`) when
 * crowded, otherwise returns all groups (up to `MAX_TREND_SERIES`) or the first
 * `DEFAULT_TREND_SERIES` non-suppressed groups ordered by `dim.ordered_values` / latest reading.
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

/** Whether two dimensions form a non-nested 2D cross table within matrix column limits. */
export function isMatrixCross(
  rows: readonly KernelRow[],
  rowDim: OutputColumn,
  colDim: OutputColumn,
): boolean {
  if (rows.length === 0) return false;
  const rowGroups = new Set<string>();
  const colGroups = new Set<string>();
  const cells = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rKey = cellGroupId(row[rowDim.key], i);
    const cKey = cellGroupId(row[colDim.key], i);
    const cellKey = JSON.stringify([rKey, cKey]);
    if (cells.has(cellKey)) return false;
    rowGroups.add(rKey);
    colGroups.add(cKey);
    cells.add(cellKey);
  }
  if (colGroups.size < 2 || colGroups.size > MAX_MATRIX_COLUMNS) return false;
  const nested = cells.size === colGroups.size || cells.size === rowGroups.size;
  if (rowGroups.size > 1 && nested) return false;
  return true;
}

export interface PresentationPayload {
  columns: readonly OutputColumn[];
  rows: readonly KernelRow[];
  meta: Pick<ExecutionMeta, "clock_points">;
  comparison?: {
    comparable: boolean;
    structurally_incompatible?: true;
    reference_run_id?: string;
    reference_row_count?: number;
    suppressed_delta_count?: number;
    unpaired_value_count?: number;
    unmatched_limited_count?: number;
    unmatched_current_count?: number;
    unmatched_reference_count?: number;
    ambiguous_key_count?: number;
    note?: string;
    measure_pairs: readonly {
      current: { key: string; title: string };
      reference: { key: string; title: string };
    }[];
    deltas?: readonly {
      measure_key: string;
      key_values?: Readonly<Record<string, Scalar>>;
      clock_label?: string;
      diff?: number;
    }[];
  };
  view_spec: {
    presentation?: ViewPresentation;
    limit?: number;
    sort?: readonly OrderSpec[];
  };
  primary_measure?: string;
}

export interface ResolvePresentationOptions {
  showAllCategories?: boolean;
  selectedSeries?: readonly string[];
}

export type PresentationMode = "table" | "kpi" | "chart";
export type ResolvedSeriesMark = "bar" | "line" | "point";

export interface ResolvedSeriesLayer {
  measure: string;
  mark: ResolvedSeriesMark;
  axis: 0 | 1;
}

export type ResolvedPlot =
  | { kind: "series"; layers: ResolvedSeriesLayer[] }
  | { kind: "rank"; measure: string; value: "current" | "delta" }
  | { kind: "matrix"; measure: string };

export const PRESENTATION_ERROR_CODES = [
  "MEASURE_UNKNOWN",
  "MEASURE_NOT_NUMERIC",
  "DUPLICATE_MEASURE",
  "TOO_MANY_MEASURES",
  "TOO_MANY_AXES",
  "LINE_REQUIRES_ORDER",
  "COMPARISON_SINGLE_MEASURE",
  "GROUPED_TREND_SINGLE_MEASURE",
  "DELTA_UNAVAILABLE",
  "RANK_UNSUPPORTED",
  "MATRIX_UNSUPPORTED",
  "SERIES_UNSUPPORTED",
] as const;
export type PresentationErrorCode = (typeof PRESENTATION_ERROR_CODES)[number];

export type InsufficientDataReason = "empty" | "no_readings" | "one_clock";

export interface PlottableMeasureInfo {
  key: string;
  title: string;
  quantity?: QuantityKind;
  value_unit?: ValueUnit;
}

export interface PresentationCapabilities {
  plottable_measures: PlottableMeasureInfo[];
  kinds: PlotSpec["kind"][];
  line_allowed: boolean;
  delta_allowed: boolean;
  can_kpi: boolean;
}

export type PresentationVerdict =
  | {
      status: "ok";
      mode: PresentationMode;
      plot?: ResolvedPlot;
      explicit: boolean;
      summary: string;
    }
  | {
      status: "insufficient_data";
      reason: InsufficientDataReason;
      message: string;
      requested: ViewPresentation;
      fallback: "empty" | "table";
      plot?: ResolvedPlot;
    }
  | {
      status: "invalid";
      code: PresentationErrorCode;
      message: string;
      suggestion: string;
      disposition: "retry_with_fix" | "ask_user";
    };

export interface PresentationResolution {
  capabilities: PresentationCapabilities;
  verdict: PresentationVerdict;
}

function numericCell(cell: KernelCell | undefined): number | null {
  return cell && !cell.suppressed && typeof cell.value === "number" && Number.isFinite(cell.value)
    ? cell.value
    : null;
}

function hasNumericValue(cell: KernelCell | undefined): boolean {
  return numericCell(cell) !== null;
}

function descendingNum(a: number | null | undefined, b: number | null | undefined): number {
  return a == null || b == null ? Number(a == null) - Number(b == null) : b - a;
}

function rowCategoryLabel(row: KernelRow, dims: readonly OutputColumn[]): string {
  if (dims.length === 1) return trendGroupLabel(row[dims[0]!.key]);
  return dims.map((d) => trendGroupLabel(row[d.key])).join(" / ");
}

function compareByDeclared(
  declared: readonly string[],
  aLabel: string,
  bLabel: string,
  direction: "asc" | "desc" = "asc",
): number {
  const rankA = declared.indexOf(aLabel);
  const rankB = declared.indexOf(bLabel);
  const knownA = rankA >= 0;
  const knownB = rankB >= 0;
  if (!knownA && !knownB) return 0;
  if (!knownA) return 1;
  if (!knownB) return -1;
  return direction === "desc" ? rankB - rankA : rankA - rankB;
}

/**
 * Row-level delta lookup for one measure. Returns `undefined` only when a minimal fixture omits
 * `key_values` on non-empty delta entries, letting callers fall back to measure-level presence.
 */
function buildDeltaLookup(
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
    const key = JSON.stringify([
      ...rawDims.map((col) => d.key_values![col]),
      clockKey && d.clock_label,
    ]);
    byRowKey.set(key, d.diff);
  }
  return (row: KernelRow) => {
    if (rawDims.some((col) => !row[col] || row[col]?.suppressed)) return null;
    const clk = clockKey ? row[clockKey] : undefined;
    if (clockKey && (clk?.suppressed || clk?.value == null)) return null;
    const key = JSON.stringify([...rawDims.map((col) => row[col]!.value), clk?.value]);
    return byRowKey.get(key) ?? null;
  };
}

/**
 * Single source of truth for categorical row ordering shared by `resolvePresentation` and
 * `compileCrystalChart`. Ordered single-dimension series with a line layer keep natural
 * `ordered_values` order (reversed only when `view_spec.sort` explicitly sorts that dimension desc)
 * even when `view_spec.sort` sorts by a measure.
 */
export function orderCategoryRowIndices(
  payload: Pick<PresentationPayload, "columns" | "rows" | "view_spec" | "comparison">,
  dims: readonly OutputColumn[],
  plot: Extract<ResolvedPlot, { kind: "rank" | "series" }>,
): number[] {
  const indices = payload.rows.map((_, i) => i);
  const singleDim = dims.length === 1 ? dims[0]! : undefined;
  const orderedSingle = Boolean(singleDim && isOrderedDimension(singleDim));
  const labels = indices.map((i) => rowCategoryLabel(payload.rows[i]!, dims));
  const byLabel = (a: number, b: number) => labels[a]!.localeCompare(labels[b]!, "zh-CN");

  if (plot.kind === "series") {
    const hasLine = plot.layers.some((l) => l.mark === "line");
    if (hasLine && orderedSingle && singleDim) {
      const primarySort = payload.view_spec.sort?.[0];
      const dir: "asc" | "desc" =
        primarySort?.column === singleDim.key && primarySort.direction === "desc" ? "desc" : "asc";
      return indices.toSorted((a, b) =>
        compareByDeclared(singleDim.ordered_values!, labels[a]!, labels[b]!, dir),
      );
    }
    if (payload.view_spec.sort?.length) return indices;
    if (orderedSingle && singleDim) {
      return indices.toSorted((a, b) =>
        compareByDeclared(singleDim.ordered_values!, labels[a]!, labels[b]!, "asc"),
      );
    }
    if (plot.layers.length === 1) {
      const mKey = plot.layers[0]!.measure;
      return indices.toSorted(
        (a, b) =>
          descendingNum(numericCell(payload.rows[a]![mKey]), numericCell(payload.rows[b]![mKey])) ||
          byLabel(a, b),
      );
    }
    return indices;
  }

  if (payload.view_spec.sort?.length) return indices;
  if (plot.value === "delta" && payload.comparison?.comparable) {
    const deltaOf = buildDeltaLookup(payload, plot.measure);
    if (deltaOf) {
      const diffs = payload.rows.map((r) => deltaOf(r));
      const absDiff = (i: number) => (diffs[i] == null ? null : Math.abs(diffs[i]!));
      return indices.toSorted(
        (a, b) =>
          descendingNum(absDiff(a), absDiff(b)) ||
          descendingNum(diffs[a], diffs[b]) ||
          byLabel(a, b),
      );
    }
  }
  if (orderedSingle && singleDim) {
    return indices.toSorted((a, b) =>
      compareByDeclared(singleDim.ordered_values!, labels[a]!, labels[b]!, "asc"),
    );
  }
  return indices.toSorted(
    (a, b) =>
      descendingNum(
        numericCell(payload.rows[a]![plot.measure]),
        numericCell(payload.rows[b]![plot.measure]),
      ) || byLabel(a, b),
  );
}

/** Human-readable chart summary for a resolved plot over `payload`. */
export function summarizeResolvedPlot(
  payload: Pick<PresentationPayload, "columns" | "rows" | "meta">,
  plot: ResolvedPlot,
): string {
  const colByKey: Record<string, OutputColumn> = Object.fromEntries(
    payload.columns.map((c) => [c.key, c]),
  );
  const dims = semanticDimensions(payload.columns, payload.rows);
  return summarizeChart(plot, colByKey, dims, isMultiClockStructure(payload));
}

function hasAnyReading(rows: readonly KernelRow[], measureKeys: readonly string[]): boolean {
  return rows.some((row) => measureKeys.some((key) => hasNumericValue(row[key])));
}

function everyMeasureHasReading(
  rows: readonly KernelRow[],
  measureKeys: readonly string[],
): boolean {
  return measureKeys.every((key) => rows.some((row) => hasNumericValue(row[key])));
}

function countPopulatedClocks(
  rows: readonly KernelRow[],
  clockKey: string,
  measureKeys: readonly string[],
  groupFilter?: { dim: OutputColumn; keys: ReadonlySet<string> },
): number {
  const clocks = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (groupFilter && !groupFilter.keys.has(cellGroupId(row[groupFilter.dim.key], i))) continue;
    const clk = row[clockKey];
    if (!clk || clk.suppressed || typeof clk.value !== "string") continue;
    if (measureKeys.some((key) => hasNumericValue(row[key]))) clocks.add(clk.value);
  }
  return clocks.size;
}

function defaultSeriesMark(
  isMultiClock: boolean,
  quantity: QuantityKind | undefined,
  axis: 0 | 1,
): ResolvedSeriesMark {
  if (isMultiClock) return quantity === "flow" ? "bar" : "line";
  return axis === 0 ? "bar" : "point";
}

function summarizeChart(
  plot: ResolvedPlot,
  colByKey: Readonly<Record<string, OutputColumn>>,
  dims: readonly OutputColumn[],
  isMultiClock: boolean,
): string {
  const titleOf = (key: string) => own(colByKey, key)?.title ?? key;
  if (plot.kind === "matrix") return `透视矩阵（${titleOf(plot.measure)}）`;
  if (plot.kind === "rank") {
    const name = titleOf(plot.measure);
    return plot.value === "delta" ? `排行条（${name} · 差值）` : `排行条（${name}）`;
  }
  const marks = new Set(plot.layers.map((l) => l.mark));
  const kindLabel =
    marks.size === 1
      ? marks.has("line")
        ? "折线图"
        : marks.has("bar")
          ? "柱状图"
          : "点图"
      : marks.has("bar") && marks.has("line")
        ? "柱线组合图"
        : marks.has("bar") && marks.has("point")
          ? "柱点组合图"
          : "组合图";
  const names = plot.layers.map((l) => titleOf(l.measure)).join("、");
  if (dims.length > 0 && (!isMultiClock || dims.length === 1)) {
    const axisLabel = dims.map((d) => d.title).join(" / ");
    return `${kindLabel}（${axisLabel} × ${names}）`;
  }
  return `${kindLabel}（${names}）`;
}

function invalid(
  code: PresentationErrorCode,
  message: string,
  suggestion: string,
  disposition: "retry_with_fix" | "ask_user",
): PresentationVerdict {
  return { status: "invalid", code, message, suggestion, disposition };
}

function insufficient(
  reason: InsufficientDataReason,
  message: string,
  requested: ViewPresentation,
  fallback: "empty" | "table",
  plot?: ResolvedPlot,
): PresentationVerdict {
  return {
    status: "insufficient_data",
    reason,
    message,
    requested,
    fallback,
    ...(plot && { plot }),
  };
}

/**
 * Shared pure-function presentation resolver and validator for both backend tools and frontend UI.
 * Distinguishes valid charts/tables/KPIs, valid requests with insufficient runtime data, and
 * invalid explicit requests that cannot be faithfully drawn.
 */
export function resolvePresentation(
  payload: PresentationPayload,
  presentation?: ViewPresentation,
  options?: ResolvePresentationOptions,
): PresentationResolution {
  const requested = presentation ?? payload.view_spec.presentation;
  const clockCol = payload.columns.find((c) => c.role === "clock");
  const dims = semanticDimensions(payload.columns, payload.rows);
  const allMeasures = payload.columns.filter((c) => c.role === "measure");
  const numericMeasures = plottableMeasures(payload.columns);
  const colByKey: Record<string, OutputColumn> = Object.fromEntries(
    payload.columns.map((c) => [c.key, c]),
  );

  const isMultiClock = isMultiClockStructure(payload);
  const cmp = payload.comparison;
  const compared = Boolean(cmp?.comparable && !cmp.structurally_incompatible);
  const hasEmptyComparisonSide =
    payload.rows.length === 0 || (cmp !== undefined && cmp.reference_row_count === 0);
  const hasRuntimeAlignmentGap =
    cmp !== undefined &&
    ((cmp.suppressed_delta_count ?? 0) > 0 ||
      (cmp.unpaired_value_count ?? 0) > 0 ||
      (cmp.unmatched_limited_count ?? 0) > 0 ||
      (cmp.unmatched_current_count ?? 0) > 0 ||
      (cmp.unmatched_reference_count ?? 0) > 0);
  const isRuntimeDataIncomparable =
    Boolean(
      cmp &&
        !cmp.comparable &&
        !cmp.structurally_incompatible &&
        cmp.reference_run_id &&
        !(cmp.ambiguous_key_count ?? 0),
    ) &&
    (hasEmptyComparisonSide || hasRuntimeAlignmentGap);
  const deltaCapable =
    Boolean(cmp && !cmp.structurally_incompatible) && (compared || isRuntimeDataIncomparable);
  const pairedKeys = new Set(compared ? (cmp?.measure_pairs.map((p) => p.current.key) ?? []) : []);
  const deltaPairedKeys = new Set(
    deltaCapable ? (cmp?.measure_pairs.map((p) => p.current.key) ?? []) : [],
  );
  const uniqueCats =
    payload.rows.length === 0 || (dims.length >= 1 && hasUniqueCategories(payload.rows, dims));
  const uniqueTrend =
    !isMultiClock ||
    !clockCol ||
    payload.rows.length === 0 ||
    (dims.length <= 1 && hasUniqueTrendCoordinates(payload.rows, clockCol, dims));

  const hasNumeric = numericMeasures.length > 0;
  const supportsSeries =
    hasNumeric && (isMultiClock ? dims.length <= 1 && uniqueTrend : dims.length >= 1 && uniqueCats);
  const supportsRank = hasNumeric && !isMultiClock && dims.length >= 1 && uniqueCats;
  const supportsMatrix =
    hasNumeric &&
    !isMultiClock &&
    dims.length === 2 &&
    (payload.rows.length === 0 || isMatrixCross(payload.rows, dims[0]!, dims[1]!));

  const orderedSingleDim = !isMultiClock && dims.length === 1 && isOrderedDimension(dims[0]!);
  const truncatedOrderedBuckets =
    orderedSingleDim &&
    payload.view_spec.limit !== undefined &&
    payload.view_spec.sort?.[0]?.column !== dims[0]!.key;

  const capabilities: PresentationCapabilities = {
    plottable_measures: numericMeasures.map(({ key, title, quantity, value_unit }) => ({
      key,
      title,
      ...(quantity && { quantity }),
      ...(value_unit && { value_unit }),
    })),
    kinds: [
      ...(supportsSeries ? (["series"] as const) : []),
      ...(supportsRank ? (["rank"] as const) : []),
      ...(supportsMatrix ? (["matrix"] as const) : []),
    ],
    line_allowed:
      supportsSeries && (isMultiClock || (orderedSingleDim && !truncatedOrderedBuckets)),
    delta_allowed:
      supportsRank && deltaCapable && numericMeasures.some((m) => deltaPairedKeys.has(m.key)),
    can_kpi: allMeasures.length > 0 && payload.rows.length <= KPI_GRID_ROWS,
  };

  const measureKeysHint = numericMeasures.length
    ? numericMeasures.map((m) => m.key).join("、")
    : "无";

  function checkMeasure(key: string): OutputColumn | PresentationVerdict {
    const col = own(colByKey, key);
    if (!col) {
      return invalid(
        "MEASURE_UNKNOWN",
        `结果中没有数值指标列「${key}」`,
        `请从当前结果的可绘图数值指标列中选择：${measureKeysHint}`,
        "retry_with_fix",
      );
    }
    if (col.role !== "measure" || col.scalar !== "number") {
      return invalid(
        "MEASURE_NOT_NUMERIC",
        `列「${col.title}」（${col.key}）不是可绘图的数值指标列`,
        `请改用数值指标列：${measureKeysHint}`,
        "retry_with_fix",
      );
    }
    return col;
  }

  function checkChartData(
    plot: ResolvedPlot,
    req: ViewPresentation,
  ): PresentationVerdict | undefined {
    if (payload.rows.length === 0) {
      return insufficient("empty", "当前结果为空（0 行），暂无数据成图", req, "empty", plot);
    }
    const keys = plot.kind === "series" ? plot.layers.map((l) => l.measure) : [plot.measure];
    if (plot.kind === "series" && isMultiClock && clockCol) {
      const groupFilter =
        dims.length === 1
          ? {
              dim: dims[0]!,
              keys: new Set(
                selectTrendGroupKeys(
                  payload.rows,
                  clockCol,
                  dims[0]!,
                  keys[0]!,
                  payload.meta.clock_points,
                  options?.selectedSeries,
                ),
              ),
            }
          : undefined;
      const populated = countPopulatedClocks(payload.rows, clockCol.key, keys, groupFilter);
      if (populated === 0) {
        return insufficient(
          "no_readings",
          "所选指标在当前结果中没有可用数值（全为空或受最小样本量保护）",
          req,
          "table",
          plot,
        );
      }
      if (populated < 2) {
        return insufficient(
          "one_clock",
          "所选指标仅在 1 个观察时点有可用数值，至少需要 2 个时点才能绘制趋势图",
          req,
          "table",
          plot,
        );
      }
      return undefined;
    }
    if (plot.kind === "matrix") {
      if (!hasAnyReading(payload.rows, keys)) {
        return insufficient(
          "no_readings",
          "所选指标在当前结果中没有可用数值（全为空或受最小样本量保护）",
          req,
          "table",
          plot,
        );
      }
      return undefined;
    }

    // Single-clock categorical rank / series: evaluate readings on the actual visible window.
    const ordered = orderCategoryRowIndices(payload, dims, plot);
    const truncated = !options?.showAllCategories && ordered.length > DEFAULT_TOP_CATEGORIES;
    const windowIndices = truncated ? ordered.slice(0, DEFAULT_TOP_CATEGORIES) : ordered;
    const windowRows = windowIndices.map((i) => payload.rows[i]!);

    if (plot.kind === "rank" && plot.value === "delta") {
      if (!compared) {
        return insufficient(
          "no_readings",
          cmp?.note ?? "所选指标在当前对照中没有可用的差值读数（为空或受最小样本量保护）",
          req,
          "table",
          plot,
        );
      }
      if (cmp?.deltas !== undefined) {
        const deltaOf = buildDeltaLookup(payload, plot.measure);
        const windowHasDelta = deltaOf
          ? windowRows.some((r) => deltaOf(r) !== null)
          : cmp.deltas.some((d) => d.measure_key === plot.measure);
        if (!windowHasDelta) {
          const anyDelta = deltaOf
            ? payload.rows.some((r) => deltaOf(r) !== null)
            : cmp.deltas.some((d) => d.measure_key === plot.measure);
          return insufficient(
            "no_readings",
            truncated && anyDelta
              ? `前 ${DEFAULT_TOP_CATEGORIES} 项没有可用的差值读数，可展开全部 ${ordered.length} 项查看`
              : "所选指标在当前对照中没有可用的差值读数（为空或受最小样本量保护）",
            req,
            "table",
            plot,
          );
        }
      }
      return undefined;
    }

    if (!hasAnyReading(windowRows, keys)) {
      return insufficient(
        "no_readings",
        truncated && hasAnyReading(payload.rows, keys)
          ? `前 ${DEFAULT_TOP_CATEGORIES} 项没有可用数值，可展开全部 ${ordered.length} 项查看`
          : "所选指标在当前结果中没有可用数值（全为空或受最小样本量保护）",
        req,
        "table",
        plot,
      );
    }
    return undefined;
  }

  function buildSeriesPlot(
    layers: readonly { measure: string; mark?: SeriesMark }[],
    cols: readonly OutputColumn[],
  ): ResolvedPlot {
    const axes = assignAxes(cols);
    return {
      kind: "series",
      layers: layers.map((layer, i) => ({
        measure: layer.measure,
        mark: layer.mark ?? defaultSeriesMark(isMultiClock, cols[i]!.quantity, axes[i]!),
        axis: axes[i]!,
      })),
    };
  }

  function okChart(plot: ResolvedPlot, explicit: boolean): PresentationVerdict {
    return {
      status: "ok",
      mode: "chart",
      plot,
      explicit,
      summary: summarizeChart(plot, colByKey, dims, isMultiClock),
    };
  }

  // 1. Explicit `plot` declaration
  if (requested?.plot) {
    const { plot } = requested;
    let resolvedPlot: ResolvedPlot;

    if (plot.kind === "series") {
      if (plot.layers.length === 0) {
        return {
          capabilities,
          verdict: invalid(
            "SERIES_UNSUPPORTED",
            "序列图至少需要指定 1 个数值指标",
            `请至少选择 1 个数值指标列：${measureKeysHint}`,
            "retry_with_fix",
          ),
        };
      }
      if (new Set(plot.layers.map((l) => l.measure)).size !== plot.layers.length) {
        return {
          capabilities,
          verdict: invalid(
            "DUPLICATE_MEASURE",
            "同一指标不能在同一图表中重复指定",
            "请移除重复的图层指标",
            "retry_with_fix",
          ),
        };
      }
      const selectedCols: OutputColumn[] = [];
      for (const layer of plot.layers) {
        const checked = checkMeasure(layer.measure);
        if ("status" in checked) return { capabilities, verdict: checked };
        selectedCols.push(checked);
      }
      if (isMultiClock) {
        if (dims.length > 1) {
          return {
            capabilities,
            verdict: invalid(
              "SERIES_UNSUPPORTED",
              `多时点且包含 ${dims.length} 个分组维度的结果无法直接绘制序列图`,
              "请改用表格展示，或将分组维度缩减至 0 或 1 个",
              "retry_with_fix",
            ),
          };
        }
        if (!uniqueTrend) {
          return {
            capabilities,
            verdict: invalid(
              "SERIES_UNSUPPORTED",
              "当前结果存在重复的时点坐标，无法绘制趋势图",
              "请改用表格展示",
              "retry_with_fix",
            ),
          };
        }
        if (dims.length === 1 && plot.layers.length > 1) {
          return {
            capabilities,
            verdict: invalid(
              "GROUPED_TREND_SINGLE_MEASURE",
              `分组趋势图一次只能展示 1 个指标，当前请求了 ${plot.layers.length} 个`,
              "请向用户确认要保留的 1 个指标，或取消分组后再叠加多个指标，或改用表格展示",
              "ask_user",
            ),
          };
        }
      } else {
        if (dims.length === 0) {
          return {
            capabilities,
            verdict: invalid(
              "SERIES_UNSUPPORTED",
              "单时点且无分组维度的结果无法绘制序列图",
              "请改用指标卡（kpi）或表格（table），或增加分组维度或观察时点",
              "retry_with_fix",
            ),
          };
        }
        if (payload.rows.length > 0 && !uniqueCats) {
          return {
            capabilities,
            verdict: invalid(
              "SERIES_UNSUPPORTED",
              "当前结果存在重复的分组类目，无法绘制序列图",
              "请改用表格展示",
              "retry_with_fix",
            ),
          };
        }
      }
      if (compared && plot.layers.length > 1) {
        return {
          capabilities,
          verdict: invalid(
            "COMPARISON_SINGLE_MEASURE",
            `对比模式下图表一次只能展示 1 个指标，当前请求了 ${plot.layers.length} 个`,
            "请向用户确认对比图要保留的 1 个指标，或改用表格查看全部对比指标",
            "ask_user",
          ),
        };
      }
      if (plot.layers.length > MAX_MULTI_MEASURES) {
        return {
          capabilities,
          verdict: invalid(
            "TOO_MANY_MEASURES",
            `同一张图表最多叠加 ${MAX_MULTI_MEASURES} 个指标，当前请求了 ${plot.layers.length} 个`,
            `请向用户确认要保留的最多 ${MAX_MULTI_MEASURES} 个指标，或改用表格展示全部指标`,
            "ask_user",
          ),
        };
      }
      const axesNeeded = unitCount(selectedCols);
      if (axesNeeded > MAX_VALUE_AXES) {
        return {
          capabilities,
          verdict: invalid(
            "TOO_MANY_AXES",
            `所选指标包含 ${axesNeeded} 种不兼容的量纲或单位，超过图表最多 ${MAX_VALUE_AXES} 条数值轴的上限`,
            `请向用户确认保留不超过 ${MAX_VALUE_AXES} 种量纲的指标，或改用表格展示`,
            "ask_user",
          ),
        };
      }
      if (!capabilities.line_allowed && plot.layers.some((l) => l.mark === "line")) {
        return {
          capabilities,
          verdict: invalid(
            "LINE_REQUIRES_ORDER",
            truncatedOrderedBuckets
              ? "结果按指标截断（limit）后分桶不再连续，不能绘制折线图"
              : "折线只能用于时间序列或有序分类维度，当前维度无自然顺序",
            truncatedOrderedBuckets
              ? '请移除 limit 后再绘制折线，或将 mark 改为 "bar" / kind: "rank"'
              : '请将 mark 改为 "bar"，或改用 kind: "rank" 绘制排行条',
            "retry_with_fix",
          ),
        };
      }
      resolvedPlot = buildSeriesPlot(plot.layers, selectedCols);
    } else if (plot.kind === "rank") {
      const checked = checkMeasure(plot.measure);
      if ("status" in checked) return { capabilities, verdict: checked };
      if (!supportsRank) {
        return {
          capabilities,
          verdict: invalid(
            "RANK_UNSUPPORTED",
            isMultiClock
              ? "多时点结果不支持排行条"
              : dims.length === 0
                ? "无分组维度的结果不支持排行条"
                : "当前结果存在重复的分组类目，不支持排行条",
            isMultiClock ? '请改用 kind: "series" 绘制趋势图' : "请改用表格或指标卡展示",
            "retry_with_fix",
          ),
        };
      }
      const value = plot.value ?? "current";
      if (value === "delta" && (!deltaCapable || !deltaPairedKeys.has(plot.measure))) {
        return {
          capabilities,
          verdict: invalid(
            "DELTA_UNAVAILABLE",
            deltaCapable
              ? `指标「${checked.title}」在对照中未配对，无法绘制差值排行`
              : "当前结果没有可比对照，无法绘制差值排行",
            '请将 value 改为 "current"（或省略）展示当前值，或先发起可比对照',
            "retry_with_fix",
          ),
        };
      }
      resolvedPlot = { kind: "rank", measure: plot.measure, value };
    } else {
      const checked = checkMeasure(plot.measure);
      if ("status" in checked) return { capabilities, verdict: checked };
      if (!supportsMatrix) {
        return {
          capabilities,
          verdict: invalid(
            "MATRIX_UNSUPPORTED",
            isMultiClock
              ? "多时点结果不支持透视矩阵"
              : dims.length !== 2
                ? `透视矩阵要求恰好 2 个分组维度，当前有 ${dims.length} 个`
                : `当前二维分组为嵌套关系、存在重复单元格或列数不在 2–${MAX_MATRIX_COLUMNS} 范围内，不构成交叉透视矩阵`,
            '请改用 kind: "rank"、kind: "series" 或表格展示',
            "retry_with_fix",
          ),
        };
      }
      resolvedPlot = { kind: "matrix", measure: plot.measure };
    }

    // Explicit non-chart default_view keeps the validated plot preference for later switching/saving.
    if (requested.default_view === "table") {
      return {
        capabilities,
        verdict: { status: "ok", mode: "table", explicit: true, summary: "表格" },
      };
    }
    if (requested.default_view === "kpi") {
      if (payload.rows.length === 0) {
        return {
          capabilities,
          verdict: insufficient("empty", "当前结果为空（0 行）", requested, "empty", resolvedPlot),
        };
      }
      return {
        capabilities,
        verdict: { status: "ok", mode: "kpi", explicit: true, summary: "指标卡" },
      };
    }

    const gap = checkChartData(resolvedPlot, requested);
    if (gap) return { capabilities, verdict: gap };
    return { capabilities, verdict: okChart(resolvedPlot, true) };
  }

  // 2. Legacy `measure` focus (without `plot`)
  if (requested?.measure) {
    const checked = checkMeasure(requested.measure);
    if ("status" in checked) return { capabilities, verdict: checked };
    if (requested.default_view === "table") {
      return {
        capabilities,
        verdict: { status: "ok", mode: "table", explicit: true, summary: "表格" },
      };
    }
    if (requested.default_view === "kpi") {
      if (payload.rows.length === 0) {
        return {
          capabilities,
          verdict: insufficient("empty", "当前结果为空（0 行）", requested, "empty"),
        };
      }
      return {
        capabilities,
        verdict: { status: "ok", mode: "kpi", explicit: true, summary: "指标卡" },
      };
    }
    let resolvedPlot: ResolvedPlot;
    if (isMultiClock) {
      if (dims.length > 1) {
        return {
          capabilities,
          verdict: invalid(
            "SERIES_UNSUPPORTED",
            `多时点且包含 ${dims.length} 个分组维度的结果无法直接绘制图表`,
            "请改用表格展示，或将分组维度缩减至 0 或 1 个",
            "retry_with_fix",
          ),
        };
      }
      if (!uniqueTrend) {
        return {
          capabilities,
          verdict: invalid(
            "SERIES_UNSUPPORTED",
            "当前结果存在重复的时点坐标，无法绘制趋势图",
            "请改用表格展示",
            "retry_with_fix",
          ),
        };
      }
      resolvedPlot = buildSeriesPlot([{ measure: checked.key }], [checked]);
    } else if (supportsMatrix) {
      resolvedPlot = { kind: "matrix", measure: checked.key };
    } else if (supportsRank) {
      if (compared && pairedKeys.has(checked.key)) {
        resolvedPlot =
          payload.rows.length <= MAX_GROUPED_BAR_CATEGORIES
            ? { kind: "series", layers: [{ measure: checked.key, mark: "bar", axis: 0 }] }
            : { kind: "rank", measure: checked.key, value: "delta" };
      } else {
        resolvedPlot = { kind: "rank", measure: checked.key, value: "current" };
      }
    } else {
      return {
        capabilities,
        verdict: invalid(
          "SERIES_UNSUPPORTED",
          "当前结果结构不支持成图",
          "请改用指标卡（kpi）或表格（table）展示",
          "retry_with_fix",
        ),
      };
    }
    const gap = checkChartData(resolvedPlot, requested);
    if (gap) return { capabilities, verdict: gap };
    return { capabilities, verdict: okChart(resolvedPlot, true) };
  }

  // 3. Explicit `default_view` without `plot` or `measure`
  if (requested?.default_view === "table") {
    return {
      capabilities,
      verdict: { status: "ok", mode: "table", explicit: true, summary: "表格" },
    };
  }
  if (requested?.default_view === "kpi") {
    if (allMeasures.length === 0) {
      return {
        capabilities,
        verdict: invalid(
          "MEASURE_NOT_NUMERIC",
          "当前结果没有指标列，无法展示为指标卡",
          "请改用表格展示",
          "retry_with_fix",
        ),
      };
    }
    if (payload.rows.length === 0) {
      return {
        capabilities,
        verdict: insufficient("empty", "当前结果为空（0 行）", requested, "empty"),
      };
    }
    return {
      capabilities,
      verdict: { status: "ok", mode: "kpi", explicit: true, summary: "指标卡" },
    };
  }
  if (requested?.default_view === "chart") {
    if (allMeasures.length === 0 || numericMeasures.length !== allMeasures.length) {
      return {
        capabilities,
        verdict: invalid(
          "MEASURE_NOT_NUMERIC",
          "结果包含非数值指标列，无法在未指定图层时直接成图",
          `请使用 plot 指定要绘制的数值指标列（${measureKeysHint}），或改用表格`,
          "retry_with_fix",
        ),
      };
    }
    if (isMultiClock && dims.length > 1) {
      return {
        capabilities,
        verdict: invalid(
          "SERIES_UNSUPPORTED",
          `多时点且包含 ${dims.length} 个分组维度的结果无法直接绘制序列图`,
          "请改用表格展示，或将分组维度缩减至 0 或 1 个",
          "retry_with_fix",
        ),
      };
    }
    if (isMultiClock && dims.length <= 1 && !uniqueTrend) {
      return {
        capabilities,
        verdict: invalid(
          "SERIES_UNSUPPORTED",
          "当前结果存在重复的时点坐标，无法绘制趋势图",
          "请改用表格展示",
          "retry_with_fix",
        ),
      };
    }
    if (isMultiClock && dims.length === 0) {
      if (numericMeasures.length === 1) {
        const plot = buildSeriesPlot([{ measure: numericMeasures[0]!.key }], numericMeasures);
        const gap = checkChartData(plot, requested);
        if (gap) return { capabilities, verdict: gap };
        return { capabilities, verdict: okChart(plot, true) };
      }
      if (compared) {
        return {
          capabilities,
          verdict: invalid(
            "COMPARISON_SINGLE_MEASURE",
            `对比模式下图表一次只能展示 1 个指标，当前结果有 ${numericMeasures.length} 个`,
            `请向用户确认要绘制的 1 个指标并用 plot 指定（可选：${measureKeysHint}），或改用表格`,
            "ask_user",
          ),
        };
      }
      if (numericMeasures.length > MAX_MULTI_MEASURES) {
        return {
          capabilities,
          verdict: invalid(
            "TOO_MANY_MEASURES",
            `当前结果包含 ${numericMeasures.length} 个指标，超过单图最多 ${MAX_MULTI_MEASURES} 个的上限`,
            `请向用户确认要保留的最多 ${MAX_MULTI_MEASURES} 个指标并用 plot 指定（可选：${measureKeysHint}），或改用表格`,
            "ask_user",
          ),
        };
      }
      if (unitCount(numericMeasures) > MAX_VALUE_AXES) {
        return {
          capabilities,
          verdict: invalid(
            "TOO_MANY_AXES",
            `当前结果包含 ${unitCount(numericMeasures)} 种不兼容量纲，超过图表最多 ${MAX_VALUE_AXES} 条数值轴的上限`,
            `请向用户确认要保留的指标并用 plot 指定（可选：${measureKeysHint}），或改用表格`,
            "ask_user",
          ),
        };
      }
      const plot = buildSeriesPlot(
        numericMeasures.map((m) => ({ measure: m.key })),
        numericMeasures,
      );
      if (payload.rows.length === 0) {
        return {
          capabilities,
          verdict: insufficient(
            "empty",
            "当前结果为空（0 行），暂无数据成图",
            requested,
            "empty",
            plot,
          ),
        };
      }
      const keys = numericMeasures.map((m) => m.key);
      if (!everyMeasureHasReading(payload.rows, keys)) {
        return {
          capabilities,
          verdict: insufficient(
            "no_readings",
            "部分指标在当前结果中没有可用数值，无法完整绘制全部指标",
            requested,
            "table",
            plot,
          ),
        };
      }
      const gap = checkChartData(plot, requested);
      if (gap) return { capabilities, verdict: gap };
      return { capabilities, verdict: okChart(plot, true) };
    }
    if (isMultiClock && dims.length === 1) {
      if (numericMeasures.length > 1) {
        return {
          capabilities,
          verdict: invalid(
            "GROUPED_TREND_SINGLE_MEASURE",
            `分组趋势图一次只能展示 1 个指标，当前结果有 ${numericMeasures.length} 个`,
            `请向用户确认要绘制的 1 个指标并用 plot 指定（可选：${measureKeysHint}），或改用表格`,
            "ask_user",
          ),
        };
      }
      const plot = buildSeriesPlot([{ measure: numericMeasures[0]!.key }], numericMeasures);
      const gap = checkChartData(plot, requested);
      if (gap) return { capabilities, verdict: gap };
      return { capabilities, verdict: okChart(plot, true) };
    }
    if (supportsMatrix && numericMeasures.length === 1) {
      const plot: ResolvedPlot = { kind: "matrix", measure: numericMeasures[0]!.key };
      const gap = checkChartData(plot, requested);
      if (gap) return { capabilities, verdict: gap };
      return { capabilities, verdict: okChart(plot, true) };
    }
    if (supportsRank) {
      if (numericMeasures.length === 1) {
        const m = numericMeasures[0]!;
        const plot: ResolvedPlot =
          compared && pairedKeys.has(m.key)
            ? payload.rows.length <= MAX_GROUPED_BAR_CATEGORIES
              ? { kind: "series", layers: [{ measure: m.key, mark: "bar", axis: 0 }] }
              : { kind: "rank", measure: m.key, value: "delta" }
            : { kind: "rank", measure: m.key, value: "current" };
        const gap = checkChartData(plot, requested);
        if (gap) return { capabilities, verdict: gap };
        return { capabilities, verdict: okChart(plot, true) };
      }
      if (compared) {
        return {
          capabilities,
          verdict: invalid(
            "COMPARISON_SINGLE_MEASURE",
            `对比模式下图表一次只能展示 1 个指标，当前结果有 ${numericMeasures.length} 个`,
            `请向用户确认要绘制的 1 个指标并用 plot 指定（可选：${measureKeysHint}），或改用表格`,
            "ask_user",
          ),
        };
      }
      if (numericMeasures.length > MAX_MULTI_MEASURES) {
        return {
          capabilities,
          verdict: invalid(
            "TOO_MANY_MEASURES",
            `当前结果包含 ${numericMeasures.length} 个指标，超过单图最多 ${MAX_MULTI_MEASURES} 个的上限`,
            `请向用户确认要绘制的指标并用 plot 指定（可选：${measureKeysHint}），或改用表格`,
            "ask_user",
          ),
        };
      }
      if (unitCount(numericMeasures) > MAX_VALUE_AXES) {
        return {
          capabilities,
          verdict: invalid(
            "TOO_MANY_AXES",
            `当前结果包含 ${unitCount(numericMeasures)} 种不兼容量纲，超过图表最多 ${MAX_VALUE_AXES} 条数值轴的上限`,
            `请向用户确认要保留的指标并用 plot 指定（可选：${measureKeysHint}），或改用表格`,
            "ask_user",
          ),
        };
      }
      if (payload.rows.length === 0) {
        const plot = buildSeriesPlot(
          numericMeasures.map((m) => ({ measure: m.key })),
          numericMeasures,
        );
        return {
          capabilities,
          verdict: insufficient(
            "empty",
            "当前结果为空（0 行），暂无数据成图",
            requested,
            "empty",
            plot,
          ),
        };
      }
      if (
        plotsTogether(numericMeasures, compared) &&
        payload.rows.length <= MAX_GROUPED_BAR_CATEGORIES
      ) {
        const plot = buildSeriesPlot(
          numericMeasures.map((m) => ({ measure: m.key })),
          numericMeasures,
        );
        if (
          !everyMeasureHasReading(
            payload.rows,
            numericMeasures.map((m) => m.key),
          )
        ) {
          return {
            capabilities,
            verdict: insufficient(
              "no_readings",
              "所选指标在当前结果中没有可用数值（部分或全部为空或受最小样本量保护）",
              requested,
              "table",
              plot,
            ),
          };
        }
        return { capabilities, verdict: okChart(plot, true) };
      }
      return {
        capabilities,
        verdict: invalid(
          "SERIES_UNSUPPORTED",
          `当前结果包含 ${payload.rows.length} 个分组，超过自动合并多指标柱图最多 ${MAX_GROUPED_BAR_CATEGORIES} 项的上限`,
          `请用 plot 指定要绘制的指标（可选：${measureKeysHint}），或改用表格`,
          "ask_user",
        ),
      };
    }
    return {
      capabilities,
      verdict: invalid(
        "SERIES_UNSUPPORTED",
        "当前结果结构不支持成图",
        "请改用指标卡（kpi）或表格（table）展示",
        "retry_with_fix",
      ),
    };
  }

  // 4. Automatic mode (no plot, no measure, default_view omitted or "auto")
  if (payload.rows.length === 0) {
    return {
      capabilities,
      verdict: insufficient("empty", "当前结果为空（0 行）", requested ?? {}, "empty"),
    };
  }
  if (allMeasures.length === 0) {
    return {
      capabilities,
      verdict: { status: "ok", mode: "table", explicit: false, summary: "表格" },
    };
  }
  if (
    payload.rows.length === 1 &&
    (dims.length === 0 ||
      (dims.length === 1 && allMeasures.length === 1 && payload.view_spec.limit === undefined))
  ) {
    return {
      capabilities,
      verdict: { status: "ok", mode: "kpi", explicit: false, summary: "指标卡" },
    };
  }
  if (
    payload.rows.length === 1 ||
    numericMeasures.length === 0 ||
    numericMeasures.length !== allMeasures.length
  ) {
    return {
      capabilities,
      verdict: { status: "ok", mode: "table", explicit: false, summary: "表格" },
    };
  }

  // Complete-by-default: auto mode only opens a chart when every measure fits cleanly without hiding columns.
  if (isMultiClock && uniqueTrend && dims.length === 0 && clockCol) {
    const canDrawAll =
      numericMeasures.length === 1 ||
      (plotsTogether(numericMeasures, compared) &&
        unitCount(numericMeasures) === 1 &&
        everyMeasureHasReading(
          payload.rows,
          numericMeasures.map((m) => m.key),
        ));
    if (
      canDrawAll &&
      countPopulatedClocks(
        payload.rows,
        clockCol.key,
        numericMeasures.map((m) => m.key),
      ) >= 2
    ) {
      const plot = buildSeriesPlot(
        numericMeasures.map((m) => ({ measure: m.key })),
        numericMeasures,
      );
      return { capabilities, verdict: okChart(plot, false) };
    }
    return {
      capabilities,
      verdict: { status: "ok", mode: "table", explicit: false, summary: "表格" },
    };
  }

  if (isMultiClock && uniqueTrend && dims.length === 1 && clockCol) {
    if (numericMeasures.length === 1) {
      const mKey = numericMeasures[0]!.key;
      const activeGroups = new Set(
        selectTrendGroupKeys(
          payload.rows,
          clockCol,
          dims[0]!,
          mKey,
          payload.meta.clock_points,
          options?.selectedSeries,
        ),
      );
      if (
        countPopulatedClocks(payload.rows, clockCol.key, [mKey], {
          dim: dims[0]!,
          keys: activeGroups,
        }) >= 2
      ) {
        const plot = buildSeriesPlot([{ measure: mKey }], numericMeasures);
        return { capabilities, verdict: okChart(plot, false) };
      }
    }
    return {
      capabilities,
      verdict: { status: "ok", mode: "table", explicit: false, summary: "表格" },
    };
  }

  if (!isMultiClock && dims.length === 1 && uniqueCats && numericMeasures.length === 1) {
    const m = numericMeasures[0]!;
    const plot: ResolvedPlot =
      compared && pairedKeys.has(m.key)
        ? payload.rows.length <= MAX_GROUPED_BAR_CATEGORIES
          ? { kind: "series", layers: [{ measure: m.key, mark: "bar", axis: 0 }] }
          : { kind: "rank", measure: m.key, value: "delta" }
        : { kind: "rank", measure: m.key, value: "current" };
    if (!checkChartData(plot, requested ?? {})) {
      return { capabilities, verdict: okChart(plot, false) };
    }
  }

  if (supportsMatrix && numericMeasures.length === 1) {
    const m = numericMeasures[0]!;
    if (hasAnyReading(payload.rows, [m.key])) {
      return { capabilities, verdict: okChart({ kind: "matrix", measure: m.key }, false) };
    }
  }

  return {
    capabilities,
    verdict: { status: "ok", mode: "table", explicit: false, summary: "表格" },
  };
}
