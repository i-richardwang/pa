import {
  type AttributionPayload,
  type AttributionSlice,
  CONSERVATION_LABEL,
  comparisonGaps,
  DEFAULT_ATTRIBUTION_SLICES,
  ORTHOGONAL_DIMENSIONS_NOTE,
  SHARE_LABEL,
  pointToDate,
  SLICE_LABEL,
} from "@pa/kernel/protocol";
import type {
  DiffSummary,
  QueryComparison,
  QueryComparisonDelta,
  CrystalBoxPayload,
  KernelRow,
  OutputColumn,
  Scalar,
} from "@pa/kernel";

/** Rows of a result, and deltas of a comparison, a model reads; the card holds all of them. */
const QUERY_ROW_CAP = 200;
const EMPTY_RESULT_GUIDANCE =
  "请用 lookup 核对筛选值和组织全名。空结果可能由组织权限裁剪造成，禁止报为 0。";
/** A one-sided group is not proof of a new or dissolved one, and its change is in no delta. */
const COMPARISON_GAPS_GUIDANCE =
  "差值未覆盖全部分组，逐项相加不等于整体变化。仅一侧出现的分组可能是新增或撤销，也可能因样本量保护或组织权限而未输出，须核实后再下结论。";
const SUPPRESSED_SENTINEL = "<suppressed>";

function compactRow(row: KernelRow, columns: OutputColumn[]): Record<string, Scalar> {
  return Object.fromEntries(
    columns
      .filter((c) => Object.hasOwn(row, c.key))
      .map(({ key }) => {
        const cell = row[key]!;
        return [key, cell.suppressed ? SUPPRESSED_SENTINEL : cell.value];
      }),
  );
}

function compactSummary({ base, changed, summary, changes, unchanged_steps }: DiffSummary) {
  return {
    base,
    changed,
    summary,
    changes: changes.map(({ change, category, node_id, description }) => ({
      change,
      category,
      node_id,
      description,
    })),
    unchanged_steps,
  };
}
type CompactDiff = ReturnType<typeof compactSummary>;
export function compactDiff(diff: DiffSummary): CompactDiff;
export function compactDiff(diff: DiffSummary | DiffSummary[]): CompactDiff | CompactDiff[];
export function compactDiff(diff: DiffSummary | DiffSummary[]) {
  return Array.isArray(diff) ? diff.map(compactSummary) : compactSummary(diff);
}
export function compactComparisonForAgent(comparison: QueryComparison, columns: OutputColumn[]) {
  const keys = new Set(columns.map((c) => c.key));
  const compact = ({ measure_title, quantity, ...entry }: QueryComparisonDelta) =>
    keys.has(entry.measure_key) ? entry : { ...entry, measure_title, quantity };
  const { diff, deltas, overall_delta, ...meta } = comparison;
  return {
    ...meta,
    ...(!meta.reference_row_count && {
      empty_reference_note: `对照侧返回 0 行，${EMPTY_RESULT_GUIDANCE}`,
    }),
    ...(diff && { diff: compactDiff(diff) }),
    ...(comparisonGaps(meta) && { coverage_note: COMPARISON_GAPS_GUIDANCE }),
    deltas: deltas.slice(0, QUERY_ROW_CAP).map(compact),
    ...(deltas.length > QUERY_ROW_CAP && { total_deltas: deltas.length, truncated: true }),
    ...(overall_delta && { overall_delta: overall_delta.map(compact) }),
  };
}

/** Why a result may hold no rows; data that ends before the clock comes ahead of the filters. */
function emptyResultNote({ meta, effective_watermarks }: CrystalBoxPayload): string {
  const last = meta.clock_points.map(pointToDate).toSorted().at(-1);
  const behind = Object.entries(effective_watermarks).filter(
    ([, mark]) => last !== undefined && pointToDate(mark) < last,
  );
  const unpublished = behind.length
    ? `${behind.map(([source, mark]) => `${source} 仅截至 ${mark}`).join("、")}，早于观察时点，相应时段可能尚无数据。`
    : "";
  return `本次查询返回 0 行。${unpublished}${EMPTY_RESULT_GUIDANCE}`;
}

export function formatQueryForAgent(
  payload: CrystalBoxPayload,
  extras?: { card_presented?: boolean },
) {
  const {
    run_id,
    trust_badge,
    title,
    publication_version,
    effective_watermarks,
    columns,
    rows,
    overall_row,
    narrative,
    diff,
    comparison,
    meta,
    can_drilldown,
  } = payload;
  return {
    ok: true,
    run_id,
    trust_badge,
    title,
    publication_version,
    effective_watermarks,
    clock_points: meta.clock_points,
    columns: columns.map(({ suppressible: _, ...column }) => column),
    rows: rows.slice(0, QUERY_ROW_CAP).map((row) => compactRow(row, columns)),
    total_rows: rows.length,
    truncated: rows.length > QUERY_ROW_CAP,
    ...(overall_row && { overall_row: compactRow(overall_row, columns) }),
    caliber: narrative.caliber,
    ...(diff && { diff: compactDiff(diff) }),
    ...(comparison && { comparison: compactComparisonForAgent(comparison, columns) }),
    meta: {
      suppressed_cell_count: meta.suppressed_cell_count,
      censored_counts: meta.censored_counts,
    },
    can_drilldown,
    card_presented: extras?.card_presented ?? true,
    ...(!rows.length && {
      empty_result_note: emptyResultNote(payload),
    }),
  };
}

/** Attributions list hundreds of figures, so they reach the model without their binary tail. */
const compactNumber = (value: number) =>
  Number.isInteger(value) ? value : Number(value.toPrecision(12));
const compactSlice = ({ key, status, ...figures }: AttributionSlice) => ({
  key,
  ...(status !== "active" && { status }),
  ...Object.fromEntries(
    Object.entries(figures).flatMap(([name, value]) =>
      typeof value === "number" ? [[name, compactNumber(value)]] : [],
    ),
  ),
});

const SLICE_FIELDS = Object.keys(SLICE_LABEL) as (keyof typeof SLICE_LABEL)[];

/** What the figures the slices of `dimensions` hold are called, so no reader has to translate them. */
function fieldLabels({ mode, dimensions }: AttributionPayload): Record<string, string> {
  const slices = dimensions.flatMap((d) => (d.status === "explained" ? d.slices : []));
  const held = (field: keyof AttributionSlice) => slices.some((s) => typeof s[field] === "number");
  return Object.fromEntries([
    ...SLICE_FIELDS.flatMap((field) => (held(field) ? [[field, SLICE_LABEL[field]]] : [])),
    ...(held("share") ? [["share", SHARE_LABEL[mode]]] : []),
  ]);
}

/** An attribution as a model reads it: the largest `top_n` slices of each dimension. */
export function formatAttributionForAgent(
  payload: AttributionPayload,
  {
    card_presented = true,
    top_n = DEFAULT_ATTRIBUTION_SLICES,
  }: { card_presented?: boolean; top_n?: number } = {},
) {
  const { dimensions, unexplored, current_total, reference_total, delta, ...head } = payload;
  const left = (status: "protected" | "skipped") => {
    const entries = dimensions.flatMap((d) =>
      d.status === status ? [{ key: d.key, title: d.title, reason: d.reason }] : [],
    );
    return entries.length ? { [status]: entries } : {};
  };
  return {
    ok: true,
    ...head,
    current_total: compactNumber(current_total),
    ...(reference_total !== undefined && { reference_total: compactNumber(reference_total) }),
    ...(delta !== undefined && { delta: compactNumber(delta) }),
    field_labels: fieldLabels(payload),
    dimensions: dimensions.flatMap((d) => {
      if (d.status !== "explained") return [];
      const { status: _, conservation, signal, slices, total_slices, ...dimension } = d;
      const shown = slices.slice(0, top_n);
      return [
        {
          ...dimension,
          conservation: `${conservation}（${CONSERVATION_LABEL[conservation]}）`,
          ...(signal && { signal: { ...signal, value: compactNumber(signal.value) } }),
          slices: shown.map(compactSlice),
          total_slices,
          truncated: total_slices > shown.length,
        },
      ];
    }),
    ...left("protected"),
    ...left("skipped"),
    ...(unexplored.length > 0 && { unexplored }),
    note: ORTHOGONAL_DIMENSIONS_NOTE,
    card_presented,
  };
}
