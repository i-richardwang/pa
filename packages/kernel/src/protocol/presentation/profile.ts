import type { KernelCell, KernelRow, OutputColumn } from "../types.ts";
import {
  KPI_GRID_ROWS,
  MAX_MATRIX_COLUMNS,
  plottableMeasures,
  type PlotSpec,
  type PlottableMeasureInfo,
  type PresentationPayload,
} from "./spec.ts";

export type AxisOrder = "clock" | "date" | "ordered" | "numeric" | "nominal";

export type ResultStageKind =
  | "empty"
  | "kpi"
  | "trend"
  | "grouped_trend"
  | "categorical"
  | "matrix"
  | "table";

export interface ResultProfile {
  rowCount: number;
  clockColumn?: OutputColumn;
  clockCount: number;
  isMultiClock: boolean;
  dimensions: OutputColumn[];
  axisOrder: AxisOrder;
  allMeasures: OutputColumn[];
  numericMeasures: OutputColumn[];
  colByKey: Readonly<Record<string, OutputColumn>>;
  compared: boolean;
  deltaCapable: boolean;
  pairedKeys: ReadonlySet<string>;
  deltaPairedKeys: ReadonlySet<string>;
  /** Sorted structural `(current.key, reference.key)` pair signatures (independent of runtime emptiness). */
  pairSignatures: readonly string[];
  uniqueCategories: boolean;
  uniqueTrend: boolean;
  supportsSeries: boolean;
  supportsRank: boolean;
  supportsMatrix: boolean;
  canKpi: boolean;
  readonly isPureKpi: boolean;
  readonly stageKind: ResultStageKind;
  singleMeasureOnly: boolean;
  hasReadableFigure: boolean;
}

export interface PresentationCapabilities {
  plottable_measures: PlottableMeasureInfo[];
  kinds: PlotSpec["kind"][];
  delta_allowed: boolean;
  can_kpi: boolean;
  single_measure_only: boolean;
  axis_order: AxisOrder;
  has_readable_figure: boolean;
}

export const UNGROUPED_TREND_LABEL = "未分类";

export function numericCell(cell: KernelCell | undefined): number | null {
  return cell && !cell.suppressed && typeof cell.value === "number" && Number.isFinite(cell.value)
    ? cell.value
    : null;
}

export function hasNumericValue(cell: KernelCell | undefined): boolean {
  return numericCell(cell) !== null;
}

export function hasAnyReading(rows: readonly KernelRow[], measureKeys: readonly string[]): boolean {
  return rows.some((row) => measureKeys.some((key) => hasNumericValue(row[key])));
}

export function everyMeasureHasReading(
  rows: readonly KernelRow[],
  measureKeys: readonly string[],
): boolean {
  return measureKeys.every((key) => rows.some((row) => hasNumericValue(row[key])));
}

export function cellGroupId(cell: KernelCell | undefined, rowIndex: number): string {
  if (cell?.suppressed) return `row:${rowIndex}`;
  const value = cell?.value ?? null;
  return `${typeof value}:${value}`;
}

export function trendGroupLabel(cell: KernelCell | undefined): string {
  if (cell?.suppressed) return "已隐藏";
  if (!cell || cell.value === null || cell.value === undefined) return UNGROUPED_TREND_LABEL;
  if (typeof cell.value === "boolean") return cell.value ? "是" : "否";
  return String(cell.value);
}

export function rowCategoryLabel(row: KernelRow, dims: readonly OutputColumn[]): string {
  if (dims.length === 1) return trendGroupLabel(row[dims[0]!.key]);
  return dims.map((d) => trendGroupLabel(row[d.key])).join(" / ");
}

export function isOrderedDimension(
  col: Pick<OutputColumn, "ordered_values"> & Partial<Pick<OutputColumn, "scalar">>,
): boolean {
  return Boolean(
    col.ordered_values?.length ||
      col.scalar === "date" ||
      col.scalar === "timestamp" ||
      col.scalar === "number",
  );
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

/** Whether `payload` has a multi-clock time-series structure (strictly tied to observation clocks). */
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

function detectAxisOrder(isMultiClock: boolean, dims: readonly OutputColumn[]): AxisOrder {
  if (isMultiClock) return "clock";
  if (dims.length !== 1) return "nominal";
  const dim = dims[0]!;
  if (dim.scalar === "date" || dim.scalar === "timestamp") return "date";
  if (dim.ordered_values?.length) return "ordered";
  if (dim.scalar === "number") return "numeric";
  return "nominal";
}

/** Single source of truth for result structural profiling across backend and UI. */
export function analyzeResult(payload: PresentationPayload): ResultProfile {
  const rowCount = payload.rows.length;
  const clockColumn = payload.columns.find((c) => c.role === "clock");
  const dimensions = semanticDimensions(payload.columns, payload.rows);
  const allMeasures = payload.columns.filter((c) => c.role === "measure");
  const numericMeasures = plottableMeasures(payload.columns);
  const colByKey: Record<string, OutputColumn> = Object.fromEntries(
    payload.columns.map((c) => [c.key, c]),
  );

  const rowClockSet = new Set<string>();
  if (clockColumn) {
    for (const row of payload.rows) {
      const cell = row[clockColumn.key];
      if (cell && !cell.suppressed && cell.value != null) rowClockSet.add(String(cell.value));
    }
  }
  const clockCount = clockColumn
    ? new Set([...payload.meta.clock_points, ...rowClockSet]).size
    : payload.meta.clock_points.length;
  const isMultiClock = Boolean(
    clockColumn &&
      (rowClockSet.size > 1 || payload.meta.clock_points.length > 1 || dimensions.length === 0),
  );
  const axisOrder = detectAxisOrder(isMultiClock, dimensions);

  const cmp = payload.comparison;
  const compared = Boolean(cmp?.comparable && !cmp.structurally_incompatible);
  const hasEmptyComparisonSide =
    rowCount === 0 || (cmp !== undefined && cmp.reference_row_count === 0);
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
  const pairSignatures = deltaCapable
    ? [
        ...new Set((cmp?.measure_pairs ?? []).map((p) => `${p.current.key}\0${p.reference.key}`)),
      ].toSorted()
    : [];

  const uniqueCategories =
    rowCount === 0 || (dimensions.length >= 1 && hasUniqueCategories(payload.rows, dimensions));
  const uniqueTrend =
    !isMultiClock ||
    !clockColumn ||
    rowCount === 0 ||
    (dimensions.length <= 1 && hasUniqueTrendCoordinates(payload.rows, clockColumn, dimensions));

  const hasNumeric = numericMeasures.length > 0;
  const supportsSeries =
    hasNumeric &&
    (isMultiClock
      ? dimensions.length <= 1 && uniqueTrend
      : dimensions.length >= 1 && uniqueCategories);
  const supportsRank = hasNumeric && !isMultiClock && dimensions.length >= 1 && uniqueCategories;
  const supportsMatrix =
    hasNumeric &&
    !isMultiClock &&
    dimensions.length === 2 &&
    (rowCount === 0 || isMatrixCross(payload.rows, dimensions[0]!, dimensions[1]!));

  const canKpi = allMeasures.length > 0 && rowCount <= KPI_GRID_ROWS;
  const isPureKpi =
    rowCount === 1 &&
    allMeasures.length > 0 &&
    (dimensions.length === 0 ||
      (dimensions.length === 1 &&
        allMeasures.length === 1 &&
        payload.view_spec.limit === undefined));
  let stageKind: ResultStageKind;
  if (rowCount === 0) stageKind = "empty";
  else if (allMeasures.length === 0) stageKind = "table";
  else if (isPureKpi) stageKind = "kpi";
  else if (rowCount === 1 || numericMeasures.length === 0) stageKind = "table";
  else if (isMultiClock) {
    stageKind =
      dimensions.length === 0 ? "trend" : dimensions.length === 1 ? "grouped_trend" : "table";
  } else if (dimensions.length === 1) stageKind = "categorical";
  else if (dimensions.length === 2) stageKind = "matrix";
  else stageKind = "table";

  // Structural single-measure constraint: remains stable even when comparison rows/reference are temporarily empty.
  const singleMeasureOnly = deltaCapable || (isMultiClock && dimensions.length === 1);
  const hasReadableFigure = hasAnyReading(
    payload.rows,
    numericMeasures.map((m) => m.key),
  );

  return {
    rowCount,
    ...(clockColumn && { clockColumn }),
    clockCount,
    isMultiClock,
    dimensions,
    axisOrder,
    allMeasures,
    numericMeasures,
    colByKey,
    compared,
    deltaCapable,
    pairedKeys,
    deltaPairedKeys,
    pairSignatures,
    uniqueCategories,
    uniqueTrend,
    supportsSeries,
    supportsRank,
    supportsMatrix,
    canKpi,
    isPureKpi,
    stageKind,
    singleMeasureOnly,
    hasReadableFigure,
  };
}

const EMPTY_KEY_SET: ReadonlySet<string> = new Set();
const EMPTY_SIGNATURES: readonly string[] = [];

/**
 * Pure structural profile for single-sided save validation against a target clock topology
 * (single-clock vs multi-clock). When `preserveRowCount` is true (source snapshot), keeps the
 * source `rowCount` so snapshot bare-chart category caps match protocol replay; for rebind targets,
 * `rowCount` is 0 (unknown future rows) so no fabricated runtime facts leak into target checks.
 */
export function profileForTargetClock(
  profile: ResultProfile,
  targetMultiClock: boolean,
  preserveRowCount = false,
): ResultProfile {
  const dims = profile.dimensions;
  const hasNumeric = profile.numericMeasures.length > 0;
  const axisOrder = detectAxisOrder(targetMultiClock, dims);
  const uniqueCategories = targetMultiClock
    ? true
    : profile.isMultiClock
      ? true
      : profile.uniqueCategories;
  const uniqueTrend = targetMultiClock
    ? profile.isMultiClock
      ? profile.uniqueTrend
      : dims.length <= 1
    : true;
  const supportsSeries =
    hasNumeric &&
    (targetMultiClock ? dims.length <= 1 && uniqueTrend : dims.length >= 1 && uniqueCategories);
  const supportsRank = hasNumeric && !targetMultiClock && dims.length >= 1 && uniqueCategories;
  const supportsMatrix =
    hasNumeric &&
    !targetMultiClock &&
    dims.length === 2 &&
    (profile.isMultiClock ? true : profile.supportsMatrix);
  const canKpi = profile.allMeasures.length > 0;
  const isPureKpi = !targetMultiClock && profile.allMeasures.length > 0 && dims.length === 0;
  const singleMeasureOnly = targetMultiClock && dims.length === 1;
  const stageKind: ResultStageKind =
    profile.allMeasures.length === 0
      ? "table"
      : isPureKpi
        ? "kpi"
        : profile.numericMeasures.length === 0
          ? "table"
          : targetMultiClock
            ? dims.length === 0
              ? "trend"
              : dims.length === 1
                ? "grouped_trend"
                : "table"
            : dims.length === 1
              ? "categorical"
              : dims.length === 2
                ? "matrix"
                : "table";
  return {
    ...profile,
    rowCount: preserveRowCount && profile.isMultiClock === targetMultiClock ? profile.rowCount : 0,
    ...(targetMultiClock ? {} : { clockColumn: undefined }),
    clockCount: targetMultiClock ? 2 : 1,
    isMultiClock: targetMultiClock,
    axisOrder,
    compared: false,
    deltaCapable: false,
    pairedKeys: EMPTY_KEY_SET,
    deltaPairedKeys: EMPTY_KEY_SET,
    pairSignatures: EMPTY_SIGNATURES,
    uniqueCategories,
    uniqueTrend,
    supportsSeries,
    supportsRank,
    supportsMatrix,
    canKpi,
    isPureKpi,
    stageKind,
    singleMeasureOnly,
    hasReadableFigure: true,
  };
}

export function capabilitiesOf(profile: ResultProfile): PresentationCapabilities {
  return {
    plottable_measures: profile.numericMeasures.map(({ key, title, quantity, value_unit }) => ({
      key,
      title,
      ...(quantity && { quantity }),
      ...(value_unit && { value_unit }),
    })),
    kinds: [
      ...(profile.supportsSeries ? (["series"] as const) : []),
      ...(profile.supportsRank ? (["rank"] as const) : []),
      ...(profile.supportsMatrix ? (["matrix"] as const) : []),
    ],
    delta_allowed:
      profile.supportsRank &&
      profile.deltaCapable &&
      profile.numericMeasures.some((m) => profile.deltaPairedKeys.has(m.key)),
    can_kpi: profile.canKpi,
    single_measure_only: profile.singleMeasureOnly,
    axis_order: profile.axisOrder,
    has_readable_figure: profile.hasReadableFigure,
  };
}
