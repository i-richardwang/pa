import {
  PRODUCT_NAME,
  recordAnswerBlock,
  recordCellKey,
  type CrystalBoxPayload,
  type RecordCell,
} from "@pa/kernel/protocol";
import { ArrowUpRight } from "lucide-react";
import { recordLabel, type CardHost } from "../card_host.ts";
import { ActionButton } from "./ActionButton.tsx";
import { RECORD_BLOCK_TEXT } from "./RunBasis.tsx";
import { RecordConditions } from "./ReadingCard.tsx";

/** External hosts may navigate to a requested answer, never read its records. */
export function RecordLinks({
  payload,
  cells,
  open,
}: {
  payload: CrystalBoxPayload;
  cells: RecordCell[];
  open: CardHost["openRecordsLink"];
}) {
  return cells.map((cell) => {
    const { measure, row } = cell;
    const title = payload.columns.find((c) => c.key === measure)?.title;
    const blocked = recordAnswerBlock(payload, cell);
    const label = recordLabel(cell.kind);
    return (
      <section
        key={recordCellKey(cell)}
        className="flex flex-col gap-1 border-t border-trans-10 pt-3 text-xs text-secondary"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-primary">
            {title}
            {row === "overall" && " · 整体"}
          </span>
          {blocked ? (
            RECORD_BLOCK_TEXT[blocked]
          ) : open ? (
            <ActionButton
              icon={<ArrowUpRight />}
              label={`在 ${PRODUCT_NAME} 中查看${label}`}
              onClick={() => open(cell)}
            />
          ) : (
            `请在 ${PRODUCT_NAME} 查看${label}，可在对话中获取链接。`
          )}
        </div>
        {!blocked && <RecordConditions payload={payload} measure={measure} inline />}
      </section>
    );
  });
}
