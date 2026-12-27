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
