import { createContext, createElement, type ReactNode, useContext, useMemo } from "react";
import { customPalette, textInk } from "./compiler/color.ts";
import type { ChartModel } from "./components/ViewModels.ts";
import { CHART_CHROME, CHART_SERIES, MINERAL_SERIES, type TokenPair } from "./design_tokens.ts";
import { useDarkTheme } from "./theme/use_dark_theme.ts";

// Drawing choices live here. The report stores only the design and an independent palette.
const designs = {
  standard: {
    line: {
      width: 2,
      smooth: 1 / 3,
      fill: { opacity: 0.08, end: 0.7, scope: "current" },
      points: "open",
    },
    bar: { maxWidth: 28, radius: 4, gap: "36%", rank: "track" },
    grid: "auto",
    labels: "axis",
  },
  briefing: {
    line: {
      width: 1.75,
      smooth: 0.4,
      fill: { opacity: 0.16, end: 1, scope: "single" },
      points: "cursor",
    },
    bar: { maxWidth: 20, radius: 7, gap: "52%", rank: "round" },
    grid: "solid",
    labels: "direct",
  },
  editorial: {
    line: { width: 2.5, smooth: false, fill: null, points: "solid" },
    bar: { maxWidth: 42, radius: 0, gap: "24%", rank: "square" },
    grid: "ruled",
    labels: "tag",
  },
} as const;

export const CHART_PALETTES = { classic: CHART_SERIES, mineral: MINERAL_SERIES };

export type ChartStyle = {
  design: keyof typeof designs;
  palette: keyof typeof CHART_PALETTES | string[];
};

export const STANDARD_STYLE: ChartStyle = { design: "standard", palette: "classic" };

function chartInk(design: ChartStyle["design"], palette: readonly TokenPair[], dark: boolean) {
  const mode = dark ? "dark" : "light";
  const tone = (pair: TokenPair) => pair[mode];
  const series = (index: number) => tone(palette[index % palette.length]!);
  return {
    ...designs[design],
    palette,
    tone,
    series,
    accent: textInk(series(0), dark),
    color(chart: ChartModel, index: number, active = true) {
      if (!active) return tone(CHART_CHROME.blurred);
      const { pair } = chart.series[index]!;
      if (pair === undefined) return series(index);
      return chart.series.length === 2 ? tone(CHART_CHROME.reference) : series(pair);
    },
  };
}
export type ChartInk = ReturnType<typeof chartInk>;

export function resolveChartStyle(style: ChartStyle, dark: boolean) {
  const palette =
    typeof style.palette === "string"
      ? CHART_PALETTES[style.palette]
      : customPalette(style.palette);
  return {
    ...chartInk(style.design, palette, dark),
    sample: (index: number) => chartInk(style.design, [palette[index]!], dark),
  };
}

const ChartInkContext = createContext<ChartInk | null>(null);

export function ChartStyleProvider({
  style = STANDARD_STYLE,
  children,
}: {
  style?: ChartStyle;
  children: ReactNode;
}) {
  const dark = useDarkTheme();
  const ink = useMemo(() => resolveChartStyle(style, dark), [style, dark]);
  return createElement(ChartInkContext, { value: ink }, children);
}

const day = resolveChartStyle(STANDARD_STYLE, false);
const night = resolveChartStyle(STANDARD_STYLE, true);

export function useChartInk() {
  const dark = useDarkTheme();
  return useContext(ChartInkContext) ?? (dark ? night : day);
}
