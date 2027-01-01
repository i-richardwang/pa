import type { BoardView } from "../protocol/boards.ts";
import {
  agentScope,
  ATTRIBUTION_SCOPE_CHANGED,
  attributionBadge,
  compactNumber,
  consoleRunUrl,
  recordKind,
  type RecordCell,
  recordLink,
  recordBlockReason,
  projectResultTable,
  isPercent,
  type AttributionPayload,
  type AttributionSlice,
  DIFFERENCE,
  comparisonGaps,
  DEFAULT_ATTRIBUTION_SLICES,
  ORTHOGONAL_DIMENSIONS_NOTE,
  pointToDate,
  rawMeasureTitle,
  resolvePresentation,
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

import { replayedComparison } from "./query.ts";

/** Board tools edit content. The reader's rendering settings have no role in a prompt. */
export function describeBoardForAgent({ chart_style: _, ...content }: BoardView) {
  return content;
}

/** Rows a model reads whole; a longer result it reads the first `PREVIEW_ROW_LIMIT` of. */
const INLINE_ROW_LIMIT = 100;
const PREVIEW_ROW_LIMIT = 30;
/**
 * Characters of rows a model reads, so that a wide table is not cut again by its host. A first row
 * over it leaves none.
 */
const INLINE_CHAR_BUDGET = 24_000;
const EMPTY_RESULT_GUIDANCE =
  "请用 lookup 核对筛选值与组织名称；空结果也可能由组织权限裁剪造成，禁止报为 0。";
/** A one-sided group is not proof of a new or dissolved one, and its change is in no delta. */
const COMPARISON_GAPS_GUIDANCE =
  "差值未覆盖全部分组，逐项相加不等于整体变化。仅一侧出现的分组可能是新增或撤销，也可能因样本量保护或组织权限而未输出，须核实后再下结论。";
/** Placed next to multi-row / attribution data so external hosts with diluted instructions still see it. */
export const ANSWER_HINT =
  "直接给出核心结论、关键数字和主要异常或驱动因素；除非用户明确要求用表格或清单列出全部内容，不要把结果照抄成表格或逐条复述。";
const QUERY_SCOPE_CHANGED_RECOMPUTED_NOTE =
  "当前账号的组织权限已相对原卡片变化，本次续查已按当前最新权限重新计算，覆盖人群与原卡片不同，勿直接与原卡片数字混读或相减。";
const QUERY_SCOPE_CHANGED_PRESERVED_NOTE =
  "当前账号的组织权限已相对原卡片扩大；本次打开或换图仍沿用原卡片记录的组织范围，未按最新权限重算。如需按当前最新权限重新计算，请用 query 传 from 与 org_scope: null（或调整筛选、分组等条件）。";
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
export function compactComparisonForAgent(
  comparison: QueryComparison,
  columns: OutputColumn[],
  persisted = false,
) {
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
    replays_on_edit: Boolean(persisted || replayedComparison(comparison)),
    persists_on_save: persisted,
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
    ? "预览行按所请求的排序返回。"
    : "预览行按默认顺序返回，并非按指标从高到低；要看排名请用 sort 配合 limit。";
  const rest = baseUrl
    ? "需要本地脚本处理全表时，用 create_export 传入 run_id 获取一次性 CSV；用户查看全表可直接使用结果卡片或通过 console_url 打开。"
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
    ...(comparison && {
      comparison: compactComparisonForAgent(
        comparison,
        columns,
        Boolean(payload.view_spec.compare_to),
      ),
    }),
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
    /** Indicates a prior-run follow-up where the viewer's live org grant differs from the recorded run. */
    scope_changed?: "preserved" | "recomputed";
    /** The console's own address, where the whole result opens; left out, no link is given. */
    baseUrl?: string;
  } = {},
) {
  const { columns, meta } = payload;
  const { records } = extras;
  const card_presented = extras.card_presented ?? true;
  const console_url = extras.baseUrl && consoleRunUrl(extras.baseUrl, payload.run_id);
  const record_actions = columns
    .filter((c) => c.role === "measure")
    .map(({ key: measure, drilldown }) => {
      const target = records?.find((c) => c.measure === measure);
      const row = records ? target?.row : recordRow(payload);
      const unavailable = recordBlockReason(payload, measure, row);
      const kind = recordKind(drilldown, row);
      if (unavailable || !kind) return { measure, unavailable: unavailable ?? "unsupported" };
      const url =
        console_url &&
        row !== undefined &&
        recordLink(console_url, payload, target ?? { measure, row, kind });
      return { measure, kind, ...(url && { url }) };
    });
  const table = projectResultTable(payload);
  const read = table.rows.map((row) => compactRow(row, table.columns));
  const inline = inlineRows(payload, read, extras.baseUrl);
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
    ...inline,
    ...(table.overall_row && { overall_row: compactRow(table.overall_row, table.columns) }),
    meta: {
      suppressed_cell_count: meta.suppressed_cell_count,
    },
    ...(extras.baseUrl && { console_url: consoleRunUrl(extras.baseUrl, payload.run_id, records) }),
    record_actions,
    ...(records && { requested_records: records }),
    card_presented,
    ...(extras.scope_changed && {
      scope_changed: true as const,
      scope_changed_note:
        extras.scope_changed === "preserved"
          ? QUERY_SCOPE_CHANGED_PRESERVED_NOTE
          : QUERY_SCOPE_CHANGED_RECOMPUTED_NOTE,
    }),
    ...(card_presented && !records && inline.returned_rows > 1 && { answer_hint: ANSWER_HINT }),
    ...(!table.rows.length && {
      empty_result_note: emptyResultNote(payload),
    }),
  };
}

function compactSlice(
  slice: AttributionSlice,
  kind: AttributionPayload["comparison_kind"],
): Record<string, unknown> {
  const { key, ...fields } = slice;
  const badge = attributionBadge(slice, kind);
  return {
    key,
    ...(badge && { status_label: badge }),
    ...Object.fromEntries(
      Object.entries(fields).map(([name, value]) => [
        name,
        typeof value === "number" ? compactNumber(value) : value,
      ]),
    ),
  };
}

function representatives(slices: readonly AttributionSlice[], count: number) {
  const shown = slices.slice(0, count);
  if (count < 2 || shown.length === slices.length) return shown;
  const part = (s: AttributionSlice) => ("deviation" in s ? s.deviation : s.contribution);
  const first = part(shown[0]!);
  const opposite = (s: AttributionSlice) => Math.sign(part(s)) * Math.sign(first) < 0;
  if (!shown.some(opposite)) {
    const other = slices.find(opposite);
    if (other) shown[count - 1] = other;
  }
  return shown;
}

const rawMeasure = (measure: AttributionPayload["measure"]) => ({
  ...measure,
  title: rawMeasureTitle(measure),
});

export function formatAttributionForAgent(
  payload: AttributionPayload,
  {
    card_presented = true,
    top_n = DEFAULT_ATTRIBUTION_SLICES,
    baseUrl,
  }: { card_presented?: boolean; top_n?: number; baseUrl?: string } = {},
) {
  const {
    dimensions,
    measure,
    measures,
    current_total,
    reference_total,
    delta,
    scope_changed,
    ...head
  } = payload;
  const left = (status: "unconserved" | "protected" | "skipped") => {
    const entries = dimensions.filter((d) => d.status === status);
    return entries.length ? entries : undefined;
  };
  const difference = payload.comparison_kind ? DIFFERENCE[payload.comparison_kind] : "构成";
  const labels = {
    current: "本组数值",
    reference: "对照数值",
    contribution: "整体贡献",
    share: delta === undefined ? "占总量" : `占总${difference}`,
    rate_effect: "自身贡献",
    mix_effect: "构成贡献",
    weight: "体量占比",
    reference_weight: "对照体量占比",
    gap: "本组与整体的差距",
    deviation: "加权偏离",
  };
  const explained = dimensions.filter((d) => d.status === "explained");
  return {
    ok: true,
    ...head,
    ...(baseUrl && { console_url: consoleRunUrl(baseUrl, payload.run_id) }),
    measure: rawMeasure(measure),
    measures: measures.map(rawMeasure),
    current_total: compactNumber(current_total),
    ...(reference_total !== undefined && { reference_total: compactNumber(reference_total) }),
    ...(delta !== undefined && { delta: compactNumber(delta) }),
    field_labels: Object.fromEntries(
      Object.entries(labels).filter(([key]) =>
        explained.some((d) => d.slices.some((s) => key in s)),
      ),
    ),
    dimensions: explained.map(({ slices, ...summary }) => {
      const shown = representatives(slices, top_n);
      return {
        ...summary,
        total_slices: slices.length,
        slices: shown.map((s) => compactSlice(s, payload.comparison_kind)),
        truncated: shown.length < slices.length,
      };
    }),
    unconserved: left("unconserved"),
    protected: left("protected"),
    skipped: left("skipped"),
    ...(scope_changed && {
      scope_changed: true as const,
      scope_changed_note: ATTRIBUTION_SCOPE_CHANGED,
    }),
    note: ORTHOGONAL_DIMENSIONS_NOTE,
    next_action: scope_changed
      ? "当前账号的组织权限已相对原卡片变化；本归因仍基于原卡片当时的组织范围。如需按当前最新权限重新计算主卡，请用 query 传 from: base_run_id 与 org_scope: null（或重新发起新查询），勿将新结果与本归因数字混读；仅查看原范围其他维度时仍可调 explain 传 run_id=base_run_id。"
      : "如需拆解当前指标的其他维度，调 explain 传 run_id=base_run_id、measure=measure.key、dimensions（取自 available_dimensions）；切换其他指标请从 measures[] 选 key（先省略 dimensions 或看 also_for）。若维度落入 unconserved（无法加总），可改用 query({ from: base_run_id, group_by }) 查看分组明细；protected 维度受隐私保护，禁止反推。",
    card_presented,
    ...(card_presented && explained.length > 0 && { answer_hint: ANSWER_HINT }),
  };
}
