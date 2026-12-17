export { PLOT_RADIUS, SERIES_COLORS, seriesColorAt } from "./chart_config.ts";
export {
  applyDocumentTheme,
  getThemePreference,
  setThemePreference,
  type ThemePreference,
} from "./theme/theme_store.ts";
export { useDarkTheme } from "./theme/use_dark_theme.ts";
export { useElementSize } from "./theme/element_size.ts";
export {
  compileView,
  toDrillCell,
  type CompiledView,
  type DrilldownTarget,
} from "./compiler/index.ts";
export {
  buildLabelColumnMap,
  formatBucketLabels,
  resolveDimensionDisplay,
} from "./compiler/result_coordinates.ts";
export { tableShadingDefaults, type TableShadingDefaults } from "./compiler/table_layout.ts";
export {
  valueBasisLabels,
  formatLabels,
  dimensionTypeLabels,
  chartTitles,
  periodLabel,
  isRateFormat,
  formatCell,
  monthLabel,
  monthRangeLabel,
} from "./compiler/format.ts";
export { DIVERGING_PALETTES, shadingStops } from "./compiler/table_shading.ts";
export {
  ViewRenderer,
  ViewPageFooter,
  PageFooterBand,
  type ViewRendererProps,
  type ViewState,
} from "./components/ViewRenderer.tsx";
export { ActionButton } from "./components/ActionButton.tsx";
export {
  compileCrystalChart,
  type CompiledCrystalChart,
} from "./compiler/crystal_chart.ts";
export {
  clockSummary,
  CrystalBoxCard,
  formatKernelValue,
  type CrystalAgentHandoff,
  type CrystalBoxCardProps,
  type CrystalDrillCell,
} from "./components/CrystalBoxCard.tsx";
export { INLINE_ROWS } from "./components/TableContent.tsx";
export { LoadingMark } from "./components/LoadingMark.tsx";
export { QueryNotesDetails } from "./components/QueryNotes.tsx";
export { ScopeBadge } from "./components/ScopeBadge.tsx";
export type { ViewActions } from "./components/ViewActions.ts";
