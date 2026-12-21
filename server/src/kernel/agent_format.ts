import type {
  DiffSummary,
  QueryComparison,
  QueryComparisonDelta,
  CrystalBoxPayload,
  KernelRow,
  OutputColumn,
  Scalar,
} from "@pa/kernel";

const QUERY_ROW_CAP = 200;
const EMPTY_RESULT_GUIDANCE =
  "请用 lookup 核对筛选值和组织全名。空结果可能由组织权限裁剪造成，禁止报为 0。";
export const SUPPRESSED_SENTINEL = "<suppressed>";

export function compactRow(row: KernelRow, columns: OutputColumn[]): Record<string, Scalar> {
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
    deltas: deltas.map(compact),
    ...(overall_delta && { overall_delta: overall_delta.map(compact) }),
  };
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
      empty_result_note: `本次查询返回 0 行，${EMPTY_RESULT_GUIDANCE}`,
    }),
  };
}
