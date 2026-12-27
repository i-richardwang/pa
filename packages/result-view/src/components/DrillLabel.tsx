import {
  type CrystalBoxPayload,
  type KernelOrgDirectoryView,
  scalarLabel,
} from "@pa/kernel/protocol";
import { ChevronRight } from "lucide-react";
import {
  canDrillNullCell,
  drillUnit,
  type DrillValue,
  type OrgDrill,
  resolveDrillTarget,
} from "../view_edit.ts";

/** A group's name; where it names a drillable hierarchy unit or optional-tier null row, the way into the level below it. */
export function DrillLabel({
  cell,
  label,
  drill,
  payload,
  orgDirectory,
  onDrill,
}: {
  cell: Parameters<typeof drillUnit>[0];
  label: string;
  drill?: OrgDrill;
  payload?: CrystalBoxPayload;
  orgDirectory?: KernelOrgDirectoryView;
  onDrill?: (unit: DrillValue | null) => void;
}) {
  const unit = drillUnit(cell);
  const nullDrill = unit === undefined && canDrillNullCell(cell, drill);
  if (!drill || !onDrill || (unit === undefined && !nullDrill)) return label;
  const value = unit ?? null;
  const target = payload ? resolveDrillTarget(payload, drill, value, orgDirectory) : drill.next;
  const title =
    value === null
      ? `下钻查看直属下级${target.title}`
      : `下钻查看「${scalarLabel(value)}」下级${target.title}`;
  return (
    <button
      type="button"
      title={title}
      onClick={() => onDrill(value)}
      className={`group inline-flex cursor-pointer items-center text-left text-pretty gap-0.5 rounded-xs hover:text-interactive-base pa-focus ${
        value === null ? "text-tertiary" : "text-primary"
      }`}
    >
      <span>{label}</span>
      {/* Hangs in the gutter: a name that stops answering must not move its column. */}
      <ChevronRight
        aria-hidden="true"
        className="-mr-3.5 size-3 shrink-0 text-tertiary opacity-0 transition-opacity group-hover:opacity-100"
      />
    </button>
  );
}
