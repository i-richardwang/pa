import {
  recordCellKey,
  recordTarget,
  type RecordPosition,
  dotted,
  hasDrilldown,
  recordAnswerBlock,
  type CrystalBoxPayload,
  type RecordCell,
} from "@pa/kernel/protocol";
import { RECORD_BLOCK_TEXT, RecordConditions, recordLabel } from "@pa/result-view";
import { ChevronDownIcon, LockKeyholeIcon } from "lucide-react";
import { type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { Button } from "#/ui/index";
import { type DrillTarget, drillContextLabel, RecordsSheet, RecordsView } from "./RecordsSheet";

type Sections = Map<string, () => void>;

/** Requested records belong to the answer. Only an unaddressed figure opens a temporary drill. */
export function useRecordAccess(
  payload: CrystalBoxPayload,
  cells?: RecordCell[],
  enabled = true,
  visit: unknown = payload,
) {
  const sections = useRef<Sections>(new Map());
  const [drill, setDrill] = useState<(DrillTarget & { visit: unknown }) | null>(null);
  const active = enabled && !payload.stale && hasDrilldown(payload);
  if (
    drill &&
    (!active ||
      drill.visit !== visit ||
      cells?.some((c) => recordCellKey(c) === recordCellKey(drill.cell)))
  )
    setDrill(null);
  function open(position: RecordPosition) {
    const cell = recordTarget(payload, position, cells);
    if (!cell) return;
    const locate = sections.current.get(recordCellKey(cell));
    if (locate) locate();
    else setDrill({ payload, cell, visit });
  }
  return {
    drilldown: active ? open : undefined,
    supplement: cells?.length ? (
      <div className="flex min-w-0 shrink-0 flex-col gap-3">
        {cells.map((cell) => (
          <RecordSection
            key={`${payload.run_id}:${recordCellKey(cell)}`}
            payload={payload}
            cell={cell}
            multiple={cells.length > 1}
            sections={sections.current}
            stale={!enabled || !!payload.stale}
          />
        ))}
      </div>
    ) : null,
    sheet: active && <RecordsSheet onClose={() => setDrill(null)} target={drill} />,
  };
}

function RecordSection({
  payload,
  cell,
  multiple,
  sections,
  stale,
}: {
  payload: CrystalBoxPayload;
  cell: RecordCell;
  multiple: boolean;
  sections: Sections;
  stale: boolean;
}): ReactElement {
  const [open, setOpen] = useState(true);
  const target = { payload, cell };
  const section = useRef<HTMLElement>(null);
  const key = recordCellKey(cell);
  useLayoutEffect(() => {
    sections.set(key, () => {
      setOpen(true);
      section.current?.focus({ preventScroll: true });
      section.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => {
      sections.delete(key);
    };
  }, [key, sections]);
  const blocked = recordAnswerBlock(payload, cell) ?? (stale ? "stale" : undefined);
  const title = recordLabel(cell.kind);
  const context = drillContextLabel(target);
  const label = multiple ? dotted([title, context]) : title;
  return (
    <section
      ref={section}
      tabIndex={-1}
      data-inline-records
      aria-label={label}
      className="flex min-w-0 flex-col border-t border-hairline pt-2"
    >
      <div className="px-3 pb-2 @xs/exhibit:px-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="inline-flex items-center gap-1 text-sm font-medium">
              <LockKeyholeIcon aria-hidden="true" className="size-3.5 text-ink-2" />
              {title}
            </span>
            <span className="wrap-anywhere text-caption text-ink-2 tabular-nums">{context}</span>
          </div>
          {!blocked && (
            <Button
              variant="tertiary-subtle"
              size="xs"
              aria-expanded={open}
              aria-label={`${open ? "收起" : "展开"}${label}`}
              onClick={() => setOpen(!open)}
            >
              {open ? "收起" : "展开"}
              <ChevronDownIcon aria-hidden="true" className={open ? "rotate-180" : undefined} />
            </Button>
          )}
        </div>
        {blocked ? (
          <p className="text-caption text-ink-2">{RECORD_BLOCK_TEXT[blocked]}</p>
        ) : (
          <RecordConditions payload={payload} measure={cell.measure} inline />
        )}
      </div>
      {!blocked && open && <RecordsView inline target={target} />}
    </section>
  );
}
