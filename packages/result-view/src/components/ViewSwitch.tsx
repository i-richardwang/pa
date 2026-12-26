import type { ChartForm, PresentationMode } from "@pa/kernel/protocol";
import {
  BarChart3,
  ChartBarDecreasing,
  ChartLine,
  ChartNoAxesCombined,
  Grid3X3,
  Hash,
  Table2,
} from "lucide-react";

const MODE = {
  kpi: { label: "指标卡", icon: Hash },
  bar: { label: "图表", icon: BarChart3 },
  line: { label: "图表", icon: ChartLine },
  combo: { label: "图表", icon: ChartNoAxesCombined },
  rank: { label: "图表", icon: ChartBarDecreasing },
  matrix: { label: "透视表", icon: Grid3X3 },
  table: { label: "表格", icon: Table2 },
} as const;

export type ViewVisual = {
  form?: ChartForm;
};

/** What a presentation is called and drawn as. */
export function viewOption(mode: PresentationMode, visual?: ViewVisual) {
  if (mode !== "chart") return MODE[mode];
  return MODE[visual?.form ?? "bar"];
}

/** The presentations one result can be read in, as icons that say their names on request. */
export function ViewSwitch({
  modes,
  mode,
  visual,
  onChange,
}: {
  modes: readonly PresentationMode[];
  mode: PresentationMode;
  /** The chart form this result draws or opens into. */
  visual?: ViewVisual;
  onChange: (mode: PresentationMode) => void;
}) {
  if (modes.length < 2) return null;
  return (
    <fieldset aria-label="视图切换" className="m-0 inline-flex shrink-0 border-0 p-0">
      {modes.map((option) => {
        const { label, icon: Icon } = viewOption(option, visual);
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
