import {
  agentScope,
  compactNumber,
  consoleRunUrl,
  recordLink,
  recordBlockReason,
  projectResultTable,
  isPercent,
  type AttributionPayload,
  type AttributionSlice,
  CONSERVATION_LABEL,
  comparisonGaps,
  DEFAULT_ATTRIBUTION_SLICES,
  ORTHOGONAL_DIMENSIONS_NOTE,
  SHARE_LABEL,
  pointToDate,
  rawMeasureTitle,
  resolvePresentation,
  SLICE_LABEL,
} from "@pa/kernel/protocol";
import type {
  DefinitionDiff,
  MetricChange,
  QueryComparison,
  QueryComparisonDelta,
  CrystalBoxPayload,
  KernelRow,
  OutputColumn,
  Scalar,
} from "@pa/kernel";

import type { RecordCell } from "../protocol/agent.ts";

/** Rows a model reads whole; a longer result it reads the first `PREVIEW_ROW_LIMIT` of. */
const INLINE_ROW_LIMIT = 100;
const PREVIEW_ROW_LIMIT = 30;
/**
 * Characters of rows a model reads, so that a wide table is not cut again by its host. A first row
 * over it leaves none.
 */
const INLINE_CHAR_BUDGET = 24_000;
const EMPTY_RESULT_GUIDANCE =
  "请用 lookup 核对筛选值和组织全名。空结果可能由组织权限裁剪造成，禁止报为 0。";
/** A one-sided group is not proof of a new or dissolved one, and its change is in no delta. */
const COMPARISON_GAPS_GUIDANCE =
  "差值未覆盖全部分组，逐项相加不等于整体变化。仅一侧出现的分组可能是新增或撤销，也可能因样本量保护或组织权限而未输出，须核实后再下结论。";
const SUPPRESSED_SENTINEL = "<suppressed>";

export function compactRow(
  row: KernelRow,
  columns: readonly Pick<OutputColumn, "key">[],
): Record<string, Scalar> {
  return Object.fromEntries(
    columns
      .filter((c) => Object.hasOwn(row, c.key))
      .map(({ key }) => {
        const cell = row[key]!;
        return [key, cell.suppressed ? SUPPRESSED_SENTINEL : cell.value];
      }),
  );
}

/**
 * A diff as a model reads it: how far apart the two are, each place where the calculation parts
 * ways with both of its sides, and the steps, parameters and pins written differently.
 */
export const compactDiff = ({ unchanged_steps: _, ...diff }: DefinitionDiff) => diff;
export const compactChanges = (changes: readonly MetricChange[]) =>
  changes.map(({ diff, ...metric }) => ({ ...metric, diff: compactDiff(diff) }));

/**
 * An overall difference; what the columns of the result say already is left out, and so is the
 * relative change of a percentage, as in those columns.
 */
function compactOverallDelta(
  deltas: readonly QueryComparisonDelta[],
  columns: readonly OutputColumn[],
) {
  const keys = new Set(columns.map((c) => c.key));
  return deltas.map(({ measure_title, quantity, pct_change, ...entry }) => ({
    ...entry,
    ...(!isPercent({ quantity, value_unit: entry.value_unit }) && { pct_change }),
    ...(!keys.has(entry.measure_key) && { measure_title, quantity }),
  }));
}

const COMPARISON_SUMMARY = [
  "kind",
  "current_label",
  "reference_label",
  "comparable",
  "note",
  "reference_run_id",
  "reference_clock",
  "point_pairs",
  "reference_row_count",
  "measure_pairs",
  "unpaired_measures",
  "reference_exclusions",
  "reference_publication_version",
  "suppressed_delta_count",
  "unmatched_current_count",
  "unmatched_reference_count",
  "unmatched_limited_count",
  "ambiguous_key_count",
  "unpaired_value_count",
] as const satisfies readonly (keyof QueryComparison)[];

/** What was compared and what it left out; the differences themselves are columns of the rows. */
export function compactComparisonForAgent(comparison: QueryComparison, columns: OutputColumn[]) {
  const { diffs, overall_delta, reference_row_count } = comparison;
  const gaps = comparisonGaps(comparison);
  const missingGroups =
    comparison.unmatched_current_count ||
    comparison.unmatched_reference_count ||
    comparison.unmatched_limited_count ||
    comparison.ambiguous_key_count;
  const coverage_note = gaps && (missingGroups ? `${gaps}${COMPARISON_GAPS_GUIDANCE}` : gaps);
  const summary = Object.fromEntries(
    COMPARISON_SUMMARY.flatMap((key) =>
      comparison[key] === undefined ? [] : [[key, comparison[key]]],
    ),
  ) as Pick<QueryComparison, (typeof COMPARISON_SUMMARY)[number]>;
  return {
    ...summary,
    ...(!reference_row_count && {
      empty_reference_note: `对照侧返回 0 行，${EMPTY_RESULT_GUIDANCE}`,
    }),
    ...(coverage_note && { coverage_note }),
    ...(diffs && { diffs: compactChanges(diffs) }),
    ...(overall_delta && { overall_delta: compactOverallDelta(overall_delta, columns) }),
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

/** The rows a model reads: all of them, or the first few with why and where the rest is. */
function inlineRows(
  { view_spec }: CrystalBoxPayload,
  rows: Record<string, Scalar>[],
  baseUrl?: string,
) {
  const size = (shown: typeof rows) => JSON.stringify(shown).length;
  const total_rows = rows.length;
  const long = total_rows > INLINE_ROW_LIMIT;
  if (!long && size(rows) <= INLINE_CHAR_BUDGET)
    return { rows, returned_rows: total_rows, total_rows, truncated: false };
  const preview = rows.slice(0, PREVIEW_ROW_LIMIT);
  while (preview.length > 0 && size(preview) > INLINE_CHAR_BUDGET) preview.pop();
  const reason = long
    ? `结果超过 ${INLINE_ROW_LIMIT} 行`
    : "表格过宽，全部内容超出单次返回的字符上限";
  const order = view_spec.sort?.length
    ? "预览行按所请求的排序排列。"
    : "预览行按内核默认顺序排列，并非按指标从高到低，要看排名请用 sort 配合 limit。";
  const rest = baseUrl
    ? "用户能看到结果卡时，可直接在卡片内浏览、搜索或导出完整 CSV，无需复述链接；具备本地命令或脚本执行环境且须处理完整表格时，用 create_export 传入 run_id 获取一次性 CSV 下载链接；无卡片界面时，把 console_url 交给用户查看与下载。"
    : "";
  const shown = preview.length
    ? `${reason}，仅返回前 ${preview.length} 行，共 ${total_rows} 行。${order}禁止用预览行推算整体或自行加总，`
    : `单行内容已超出单次返回的字符上限，已省略预览行，共 ${total_rows} 行。可减少指标或分组后重新查询，`;
  return {
    rows: preview,
    returned_rows: preview.length,
    total_rows,
    truncated: true,
    truncation_reason: long ? ("row_limit" as const) : ("size_limit" as const),
    truncation_note: `${shown}分析性问题请用 sort、limit、filters、org_scope 或 explain 求解。${rest}`,
  };
}

/** A run as both the query and a later inspection may explain it, without result rows. */
export function describeRunForAgent(payload: CrystalBoxPayload) {
  const {
    run_id,
    trust_badge,
    title,
    publication_version,
    effective_watermarks,
    reading,
    run_facts,
    diffs,
    comparison,
    columns,
  } = payload;
  return {
    run_id,
    trust_badge,
    title,
    ...agentScope(payload),
    metrics: payload.view_spec.metrics,
    clock_points: payload.meta.clock_points,
    publication_version,
    ...(payload.stale && { stale: true }),
    effective_watermarks,
    reading,
    run_facts,
    ...(diffs && { diffs: compactChanges(diffs) }),
    ...(comparison && { comparison: compactComparisonForAgent(comparison, columns) }),
  };
}

/** Only a single visible row can identify records without an explicit request for the total. */
export function recordRow(payload: CrystalBoxPayload, row?: "overall") {
  if (row === "overall") return payload.overall_row ? row : undefined;
  return payload.rows.length === 1 ? 0 : undefined;
}

export function formatQueryForAgent(
  payload: CrystalBoxPayload,
  extras: {
    card_presented?: boolean;
    records?: RecordCell[];
    /** The console's own address, where the whole result opens; left out, no link is given. */
    baseUrl?: string;
  } = {},
) {
  const { columns, meta } = payload;
  const { records } = extras;
  const console_url = extras.baseUrl && consoleRunUrl(extras.baseUrl, payload.run_id);
  const record_actions = columns
    .filter((c) => c.role === "measure")
    .map(({ key: measure, drilldown }) => {
      const row = records ? records.find((c) => c.measure === measure)?.row : recordRow(payload);
      const unavailable = recordBlockReason(payload, measure, row);
      if (unavailable || !drilldown) return { measure, unavailable: unavailable ?? "unsupported" };
      const kind = drilldown.people ? "people" : drilldown.kind;
      const url =
        console_url && row !== undefined && recordLink(console_url, payload, measure, row);
      return { measure, kind, ...(url && { url }) };
    });
  const table = projectResultTable(payload);
  const read = table.rows.map((row) => compactRow(row, table.columns));
  const { capabilities, verdict } = resolvePresentation(payload);
  const presentation =
    verdict.status === "ok"
      ? {
          mode: verdict.mode,
          ...(verdict.mode === "chart" && { plot: verdict.spec }),
          summary: verdict.summary,
        }
      : verdict.status === "insufficient_data"
        ? {
            mode: verdict.fallback,
            requested: verdict.requested,
            note: verdict.message,
          }
        : {
            mode: "table" as const,
            note: verdict.message,
          };
  return {
    ok: true,
    ...describeRunForAgent(payload),
    columns: table.columns,
    plottable_measures: capabilities.plottable_measures,
    presentation,
    ...inlineRows(payload, read, extras.baseUrl),
    ...(table.overall_row && { overall_row: compactRow(table.overall_row, table.columns) }),
    meta: {
      suppressed_cell_count: meta.suppressed_cell_count,
    },
    ...(console_url && { console_url }),
    record_actions,
    card_presented: extras.card_presented ?? true,
    ...(!table.rows.length && {
      empty_result_note: emptyResultNote(payload),
    }),
  };
}

/** Attributions list hundreds of figures, so they reach the model without their binary tail. */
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

const rawMeasure = (measure: AttributionPayload["measure"]) => ({
  ...measure,
  title: rawMeasureTitle(measure),
});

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
  const {
    dimensions,
    unexplored,
    measure,
    measures,
    current_total,
    reference_total,
    delta,
    ...head
  } = payload;
  const left = (status: "protected" | "skipped") => {
    const entries = dimensions.flatMap((d) =>
      d.status === status ? [{ key: d.key, title: d.title, reason: d.reason }] : [],
    );
    return entries.length ? { [status]: entries } : {};
  };
  return {
    ok: true,
    ...head,
    measure: rawMeasure(measure),
    measures: measures.map(rawMeasure),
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
