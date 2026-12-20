import type { CrystalBoxPayload, KernelRow, OutputColumn, Scalar } from "@pa/kernel";
import type { alignComparison } from "./comparison.ts";
export const ANALYZE_ROW_CAP = 200;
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

export function formatQueryForAgent(
  payload: CrystalBoxPayload,
  comparison?: ReturnType<typeof alignComparison>,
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
    rows: rows.slice(0, ANALYZE_ROW_CAP).map((row) => compactRow(row, columns)),
    total_rows: rows.length,
    truncated: rows.length > ANALYZE_ROW_CAP,
    ...(overall_row && { overall_row: compactRow(overall_row, columns) }),
    caliber: narrative.caliber,
    ...(diff && { diff }),
    ...(comparison && { comparison }),
    meta: {
      suppressed_cell_count: meta.suppressed_cell_count,
      censored_counts: meta.censored_counts,
    },
    can_drilldown,
    card_presented: extras?.card_presented ?? true,
    ...(!rows.length && {
      empty_result_note:
        "请用 lookup 核对筛选值和组织全名。空结果可能由组织权限裁剪造成，禁止报为 0。",
    }),
  };
}
