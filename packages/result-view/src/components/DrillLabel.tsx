import { ChevronRight } from "lucide-react";
import { drillUnit, type OrgDrill } from "../view_edit.ts";

/** A group's name; where it names an organization unit, the way into the level below it. */
export function DrillLabel({
  cell,
  label,
  drill,
  onDrill,
}: {
  cell: Parameters<typeof drillUnit>[0];
  label: string;
  drill?: OrgDrill;
  onDrill?: (unit: string) => void;
}) {
  const unit = drillUnit(cell);
  if (!drill || !onDrill || !unit) return label;
  return (
    <button
      type="button"
      title={`下钻查看「${unit}」下级${drill.next.title}`}
      onClick={() => onDrill(unit)}
      className="group inline-flex cursor-pointer items-center gap-0.5 rounded-xs text-primary hover:text-interactive-base pa-focus"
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
