import {
  type AttributionPayload,
  type CardPayload,
  CONSERVATION_LABEL,
  type CrystalBoxPayload,
  isAttribution,
  ORTHOGONAL_DIMENSIONS_NOTE,
} from "@pa/kernel/protocol";
import {
  attributionHeadline,
  attributionTable,
  cellLabel,
  formatMeasureDelta,
  formatMeasureValue,
  periodText,
} from "@pa/result-view";
import type { EvidenceCell } from "@pa/server/console-protocol";
import { createContext, use } from "react";

export interface EvidenceRef {
  evidence_id: string;
  cell?: EvidenceCell;
}

export interface EvidenceLink {
  /** What the pointer or the last click singles out, in prose or in an exhibit. */
  active: EvidenceRef | undefined;
  hover: (ref: EvidenceRef | undefined) => void;
  /** Moves to the nearest exhibit of the evidence and singles it out, or opens it when none is. */
  reveal: (ref: EvidenceRef, from: Element) => void;
  /** Ends what `reveal` singled out, once its exhibit has lost the focus. */
  release: () => void;
  /** Whether anything on screen calls the evidence by its id. */
  cited: (evidenceId: string) => boolean;
  /** The card of a piece of evidence, when the conversation shows it. */
  cardOf: (evidenceId: string) => CardPayload | undefined;
}

export const EvidenceLinkContext = createContext<EvidenceLink>({
  active: undefined,
  hover: () => {},
  reveal: () => {},
  release: () => {},
  cited: () => false,
  cardOf: () => undefined,
});
export const useEvidenceLink = (): EvidenceLink => use(EvidenceLinkContext);

const FIGURE = { reference_value: "对照值", diff: "差值", pct_change: "变化率" } as const;

/** Where a figure stands in its card, in the words of the card: group, column and value. */
export function describeCell(payload: CardPayload, cell: EvidenceCell): string | undefined {
  if (isAttribution(payload)) return undefined;
  const row = cell.row_index === undefined ? payload.overall_row : payload.rows[cell.row_index];
  const column = payload.columns.find((c) => c.key === cell.col_key);
  if (!column || (!row && cell.row_index !== undefined)) return undefined;
  const group = payload.columns
    .filter((c) => c.role !== "measure")
    .flatMap((c) => {
      const value = row?.[c.key];
      return value && !value.suppressed ? [cellLabel(value.value)] : [];
    });
  const place = [...(cell.row_index === undefined ? ["整体"] : group), column.title].join(" · ");
  if (cell.comparison) return `${place} · ${FIGURE[cell.comparison]}`;
  const shown = row?.[cell.col_key];
  return shown && !shown.suppressed
    ? `${place} = ${formatMeasureValue(shown.value, column)}`
    : place;
}

/** Changes a static summary lists; the rest are only counted. */
const SUMMARY_DELTAS = 8;

/**
 * A comparison card as text: a saved view replays one side only, so on a board its differences can
 * only be told, as of when they were measured.
 */
export function comparisonSummary(payload: CrystalBoxPayload): string {
  const { comparison, title, meta, columns } = payload;
  if (!comparison) return "";
  const { current_label, reference_label, note, comparable, suppressed_delta_count } = comparison;
  const deltas = comparison.overall_delta?.length
    ? [...comparison.overall_delta, ...comparison.deltas]
    : comparison.deltas;
  const lines = deltas.slice(0, SUMMARY_DELTAS).map((delta) => {
    const group = Object.values(delta.key_values).map((value) => cellLabel(value));
    const column = columns.find((c) => c.key === delta.measure_key) ?? {};
    const { diff, change } = formatMeasureDelta(delta);
    const name = [...(group.length ? group : ["整体"]), delta.measure_title].join(" · ");
    return `- ${name}：${formatMeasureValue(delta.current_value, column)}（${[diff, change].filter(Boolean).join("，")}）`;
  });
  const rest = deltas.length - lines.length;
  return [
    `**${title}**`,
    `${periodText(current_label)} 对比 ${periodText(reference_label)} · 观察时点 ${meta.clock_points.map(periodText).join("、")}`,
    ...(comparable ? [] : [note ?? "两侧无法逐行对比"]),
    ...(lines.length ? [lines.join("\n")] : []),
    ...(rest > 0 ? [`另有 ${rest} 项变化未列出。`] : []),
    ...(suppressed_delta_count > 0 ? [`${suppressed_delta_count} 项因保护规则隐藏。`] : []),
  ].join("\n\n");
}

/** Groups a static summary names per dimension. */
const SUMMARY_SLICES = 3;

/** An attribution as text: a board replays queries, and an attribution is not one. */
export function attributionSummary(payload: AttributionPayload): string {
  const { title, measure, dimensions } = payload;
  const current = periodText(payload.current_label);
  const reference = payload.reference_label && periodText(payload.reference_label);
  const { total, change } = attributionHeadline(payload);
  const lines = dimensions.map((dimension) => {
    if (dimension.status !== "explained") return `- ${dimension.title}：${dimension.reason}`;
    const { figure, rows } = attributionTable(payload, dimension);
    const named = rows
      .slice(0, SUMMARY_SLICES)
      .map((row) => `${row.label} ${row.figure}`)
      .join("；");
    const rest = dimension.total_slices - Math.min(rows.length, SUMMARY_SLICES);
    const more = rest > 0 ? `；另有 ${rest} 个分组` : "";
    return `- ${dimension.title}（${CONSERVATION_LABEL[dimension.conservation]}，${figure}）：${named}${more}`;
  });
  return [
    `**${title}**`,
    `${measure.title} ${total}${change ? `（${change.text}）` : ""} · ${reference ? `${current} 对比 ${reference}` : current}`,
    ...(lines.length ? [lines.join("\n")] : []),
    ORTHOGONAL_DIMENSIONS_NOTE,
  ].join("\n\n");
}
