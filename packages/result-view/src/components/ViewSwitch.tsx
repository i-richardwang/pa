import { BarChart3, Grid3X3, Hash, Table2 } from "lucide-react";
import type { ViewMode } from "../compiler/chart_decision.ts";

const MODE = {
  kpi: { label: "指标卡", icon: Hash },
  chart: { label: "图表", icon: BarChart3 },
  matrix: { label: "透视表", icon: Grid3X3 },
  table: { label: "表格", icon: Table2 },
} as const;

/** What a presentation is called; the drawing of a result with two groupings is a matrix. */
export const viewOption = (mode: ViewMode, matrix: boolean) =>
  MODE[mode === "chart" && matrix ? "matrix" : mode];

/** The presentations one result can be read in, as icons that say their names on request. */
export function ViewSwitch({
  modes,
  mode,
  matrix,
  onChange,
}: {
  modes: readonly ViewMode[];
  mode: ViewMode;
  /** The drawing of this result is a matrix. */
  matrix: boolean;
  onChange: (mode: ViewMode) => void;
}) {
  if (modes.length < 2) return null;
  return (
    <fieldset aria-label="视图切换" className="m-0 inline-flex shrink-0 border-0 p-0">
      {modes.map((option) => {
        const { label, icon: Icon } = viewOption(option, matrix);
        return (
          <button
            key={option}
            type="button"
            aria-label={label}
            aria-pressed={mode === option}
            title={label}
            onClick={() => onChange(option)}
            className="grid size-7 cursor-pointer place-items-center rounded-md text-tertiary hover:bg-trans-5 hover:text-primary aria-pressed:text-primary pa-focus"
          >
            <Icon className="size-4" />
          </button>
        );
      })}
    </fieldset>
  );
}
