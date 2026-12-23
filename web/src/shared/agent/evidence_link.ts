import {
  type CardPayload,
  cellLabel,
  formatMeasureValue,
  isAttribution,
} from "@pa/kernel/protocol";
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
