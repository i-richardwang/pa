import {
  type AttributionPayload,
  attributionHeadline,
  attributionTable,
  type CardPayload,
  cellLabel,
  comparisonGaps,
  CONSERVATION_LABEL,
  type CrystalBoxPayload,
  formatMeasureDelta,
  formatMeasureValue,
  isAttribution,
  measureTitle,
  ORTHOGONAL_DIMENSIONS_NOTE,
  periodText,
  resultContext,
} from "@pa/kernel/protocol";
import type { Principal } from "../platform/principal.ts";
import type { SaveIntent } from "../protocol/artifacts.ts";
import {
  type BoardPreset,
  type BoardView,
  type BoardVisibility,
  GRID_COLUMNS,
  TILE_ROWS,
} from "../protocol/boards.ts";
import type { KernelBoardService, NewTile } from "./boards.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import type { KernelService } from "./service.ts";

/** A part of an answer as the server itself has read it back: its text, or a card it shows. */
export type BriefPiece =
  | { kind: "prose"; markdown: string; publication_version: string }
  | {
      kind: "card";
      payload: CardPayload;
      title?: string;
      /** These two apply to a card kept as a view, not to one told in words. */
      description?: string;
      intent?: Exclude<SaveIntent, "custom">;
    };

interface BriefBoard {
  title: string;
  description?: string;
  preset: BoardPreset;
  visibility: BoardVisibility;
  /** In reading order. */
  pieces: readonly BriefPiece[];
}

export type BriefBoardWriter = (
  principal: Principal,
  board: BriefBoard,
  envelope?: ExecutionEnvelope,
) => Promise<BoardView>;

/** Characters of a full-width text tile per grid row. */
const CHARS_PER_ROW = 70;

/** Rows a full-width text needs, so that it is read without scrolling in all but long cases. */
function textRows(markdown: string): number {
  const rows = markdown
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CHARS_PER_ROW)), 0);
  return Math.min(Math.max(Math.ceil(rows * 0.6) + 1, 2), TILE_ROWS.spacious);
}

const textTile = (markdown_text: string, authored_publication_version: string): NewTile => ({
  kind: "markdown",
  markdown_text,
  authored_publication_version,
  size: { w: GRID_COLUMNS, h: textRows(markdown_text) },
});

/** Changes a static summary lists; the rest are only counted. */
const SUMMARY_DELTAS = 8;

/**
 * A comparison card as text: a saved view replays one side only, so on a board its differences can
 * only be told, as of when they were measured.
 */
export function comparisonSummary(
  payload: CrystalBoxPayload,
  comparison: NonNullable<CrystalBoxPayload["comparison"]>,
): string {
  const { title, meta, columns } = payload;
  const { scope, order } = resultContext(payload);
  const scopeLine = [...scope, payload.view_spec.limit !== undefined && order]
    .filter(Boolean)
    .join(" · ");
  const { current_label, reference_label, note, comparable, suppressed_delta_count } = comparison;
  const deltas = [...(comparison.overall_delta ?? []), ...comparison.deltas];
  const lines = deltas.slice(0, SUMMARY_DELTAS).map((delta) => {
    const group = Object.values(delta.key_values).map((value) => cellLabel(value));
    const column = columns.find((c) => c.key === delta.measure_key) ?? {};
    const { diff, change } = formatMeasureDelta(delta);
    const name = [
      ...(group.length ? group : ["整体"]),
      measureTitle({ ...delta, title: delta.measure_title }),
    ].join(" · ");
    return `- ${name}：${formatMeasureValue(delta.current_value, column)}（${[diff, change].filter(Boolean).join("，")}）`;
  });
  const rest = deltas.length - lines.length;
  const gaps = comparable && comparisonGaps(comparison);
  return [
    `**${title}**`,
    `${periodText(current_label)} 对比 ${periodText(reference_label)} · 观察时点 ${meta.clock_points.map(periodText).join("、")}`,
    ...(scopeLine
      ? [comparison.kind === "peer" || comparison.kind === "run" ? `当前：${scopeLine}` : scopeLine]
      : []),
    ...(comparable ? [] : [note ?? "两侧无法逐行对比"]),
    ...(lines.length ? [lines.join("\n")] : []),
    ...(rest > 0 ? [`另有 ${rest} 项变化未列出。`] : []),
    ...(gaps ? [gaps] : []),
    ...(comparable && suppressed_delta_count > 0
      ? [`${suppressed_delta_count} 项因保护规则隐藏。`]
      : []),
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
    `${measureTitle(measure)} ${total}${change ? `（${change.text}）` : ""} · ${reference ? `${current} 对比 ${reference}` : current}`,
    ...(payload.scope?.length ? [payload.scope.join(" · ")] : []),
    ...(lines.length ? [lines.join("\n")] : []),
    ORTHOGONAL_DIMENSIONS_NOTE,
  ].join("\n\n");
}

/** The words that stand for a card no saved view can replay; nothing when a view can. */
function toldInWords(payload: CardPayload): string | undefined {
  if (isAttribution(payload)) return attributionSummary(payload);
  return payload.comparison && comparisonSummary(payload, payload.comparison);
}

/**
 * Creates a board from verified pieces of an answer: text as text, each card as a view saved along
 * with it. The views and the board are written in one transaction, so a refusal leaves neither.
 */
export function writeBriefBoard(
  kernel: KernelService,
  boards: KernelBoardService,
  principal: Principal,
  { pieces, ...board }: BriefBoard,
  envelope: ExecutionEnvelope = {},
): Promise<BoardView> {
  const { preset, visibility } = board;
  return kernel.audit.audited(principal, envelope, { action: "board_create" }, async () => {
    const budgeted = kernel.gate.budgeted(envelope);
    const writes: (() => NewTile)[] = [];
    for (const piece of pieces) {
      if (piece.kind === "prose") {
        const tile = textTile(piece.markdown, piece.publication_version);
        writes.push(() => tile);
        continue;
      }
      const { kind: _, payload, ...named } = piece;
      const words = toldInWords({ ...payload, title: named.title ?? payload.title });
      if (words) {
        if (isAttribution(payload)) {
          await kernel.cards.openAttribution(principal, payload.run_id, undefined, budgeted, {
            allowRedacted: false,
          });
        } else {
          await kernel.cards.open(principal, payload.run_id, { envelope: budgeted });
        }
        writes.push(() => textTile(words, payload.publication_version));
        continue;
      }
      const { run_id } = payload;
      const { size, save } = await kernel.views.prepareTile(
        principal,
        { run_id, visibility, ...named },
        preset,
        budgeted,
      );
      writes.push(() => ({ kind: "artifact", artifact_id: save().value.id, size }));
    }
    const id = kernel.work.atomic(() => {
      envelope.signal?.throwIfAborted();
      return boards.addTiles(
        principal,
        board,
        writes.map((write) => write()),
      );
    });
    return { value: await boards.get(principal, id), audit: { target_id: id } };
  });
}
