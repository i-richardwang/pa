import {
  formatMeasureValue,
  recordKind,
  type RecordPosition,
  HIDDEN_LABEL,
  type KernelCell,
  type OutputColumn,
} from "@pa/kernel/protocol";
import { LockKeyhole } from "lucide-react";
import { recordLabel } from "../card_host.ts";

export const SUPPRESSED_TITLE = "样本量低于隐私保护阈值，已隐藏";
const DRILL_VALUE_CLASS =
  "cursor-pointer rounded-xs underline decoration-dotted underline-offset-[0.18em] decoration-trans-25 hover:text-interactive-strong hover:decoration-solid hover:decoration-interactive-base focus-visible:text-interactive-strong focus-visible:decoration-solid focus-visible:decoration-interactive-base pa-focus";

export function DrillButton({
  title,
  label,
  children,
  onDrill,
  padded = false,
}: {
  title: string;
  label: string;
  children: string;
  onDrill: React.MouseEventHandler<HTMLButtonElement>;
  padded?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      data-drilldown-cell="true"
      className={padded ? `-m-1 p-1 ${DRILL_VALUE_CLASS}` : DRILL_VALUE_CLASS}
      onClick={(event) => {
        // WebKit does not focus a button on pointer activation. Establish the
        // return point before the host opens the records panel.
        event.currentTarget.focus({ preventScroll: true });
        onDrill(event);
      }}
    >
      {children}
    </button>
  );
}

export function ValueCell({
  cell,
  column,
  decimals,
  position,
  onDrill,
}: {
  cell: KernelCell | undefined;
  column: OutputColumn;
  /** Shared with the figures above and below. */
  decimals?: number;
  position?: RecordPosition["row"];
  onDrill?: () => void;
}) {
  if (cell?.suppressed)
    return (
      <span
        title={SUPPRESSED_TITLE}
        data-suppressed="true"
        className="inline-flex items-center gap-1 text-secondary"
        role="img"
        aria-label={HIDDEN_LABEL}
      >
        <LockKeyhole className="size-3" />—
      </span>
    );
  const empty = cell?.value === null || cell?.value === undefined;
  const text = formatMeasureValue(cell?.value ?? null, column, decimals);
  if (!onDrill || empty) return <span className={empty ? "text-tertiary" : undefined}>{text}</span>;
  const action = `查看「${column.title}」${recordLabel(recordKind(column.drilldown, position))}`;
  return (
    <DrillButton padded title={action} label={`${text}，${action}`} onDrill={onDrill}>
      {text}
    </DrillButton>
  );
}
