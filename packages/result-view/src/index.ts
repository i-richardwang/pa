export * from "./design_tokens.ts";

export { VIEW_SCENES, type SceneTraits, type ViewScene } from "./scene.ts";
export {
  PRESENTATION_META_KEY,
  MOTION,
  SERIES_COLORS,
  CHART_DARK_COLORS,
  themedColor,
  PLOT_PADDING,
  PLOT_FRAME,
  PLOT_RADIUS,
  sceneInsetClass,
  legendRowClass,
  chartMarkerClass,
  CHART_HEIGHT,
  RANK_ROW,
  PIE_DONUT,
  LABEL_COLUMN,
  labelColumnWidth,
  barChartHeight,
  seriesColorAt,
  axisLabelStyle,
  insideValueLabel,
  axisLineStyle,
  axisTickStyle,
  gridSplit,
  gridSplitEdge,
  noSplit,
  VALUE_SPLIT,
  VALUE_LABEL_HEADROOM,
  VALUE_LABEL_GAP,
  valueLabelPillWidth,
  SERIES_Z,
  seriesZ,
  haloZ,
  focusedColor,
  focusPatch,
  lineHalo,
  latestMarkPoint,
  lineSeriesPreferences,
  barSeriesPreferences,
  pointerOption,
  valueLabel,
  valueAxisOption,
  OPTION_BASE,
  GRID,
  buildCartesianChart,
  buildHorizontalBarChart,
  buildPieChart,
  type CartesianChartInput,
  type HorizontalBarChartInput,
  type PieChartInput,
} from "./chart_config.ts";

export {
  applyDocumentTheme,
  getThemePreference,
  setThemePreference,
  subscribeTheme,
  themeSnapshot,
  type ResolvedTheme,
  type ThemePreference,
} from "./theme/theme_store.ts";
export { useDarkTheme } from "./theme/use_dark_theme.ts";
export { observeElementSize, useElementSize, type ElementSize } from "./theme/element_size.ts";
export { watchDismiss, useDismiss, type DismissEvent, type DismissHost } from "./theme/dismiss.ts";

export {
  compileView,
  channelPool,
  isAdditiveMeasure,
  resolveDrilldownTarget,
  toDrillCell,
  drillCell,
  type CompileViewOptions,
  type CompiledView,
  type ViewNotice,
  type ViewNoticeKind,
  type DrilldownTarget,
  type DrillCell,
  type DrillAction,
} from "./compiler/index.ts";
export {
  compileTableLayout,
  tableShadingDefaults,
  buildLabelColumnMap,
  resolveDimensionDisplay,
  formatBucketLabels,
  rowBucketIndex,
  type TableAxis,
  type TableLayoutStatus,
  type TableCompilation,
  type TableShadingDefaults,
} from "./compiler/table_layout.ts";
export {
  DEFAULT_DECIMALS,
  valueBasisLabels,
  formatLabels,
  dimensionTypeLabels,
  chartTitles,
  toCell,
  periodLabel,
  bucketLabel,
  formatValue,
  memberShortName,
  columnFormat,
  columnDecimals,
  isRateFormat,
  isRateColumn,
  isTimeColumn,
  toNumber,
  isBlankCell,
  cellLabel,
  formatCell,
  formatSignedDelta,
  formatTick,
  formatSeriesValue,
  compareCells,
  monthLabel,
  monthRangeLabel,
  observationStatus,
  observationSummary,
} from "./compiler/format.ts";
export {
  DIVERGING_PALETTES,
  divergingPalette,
  compileTableShading,
  shadingDataScale,
  shadingStops,
  shadeCell,
  type CellShade,
  type ShadingScale,
  type TableShading,
} from "./compiler/table_shading.ts";
export {
  legendShares,
  readoutModel,
  type ReadoutModel,
  type ReadoutRow,
} from "./compiler/readout.ts";
export {
  plotRect,
  gridRect,
  plotSize,
  legendTotal,
  renderOption,
  type RenderState,
  type Viewport,
} from "./compiler/chart_render.ts";

export {
  ViewRenderer,
  ViewPageFooter,
  PageFooterBand,
  type ViewRendererProps,
  type ViewState,
} from "./components/ViewRenderer.tsx";
export { ActionButton } from "./components/ActionButton.tsx";
export { Badge } from "./components/Badge.tsx";
export {
  DataTable,
  INLINE_ROWS,
  resolveTableSort,
  type TableSort,
} from "./components/DataTable.tsx";
export {
  ViewChartCanvas,
  applyPin,
  readoutPosition,
  subscribeReadout,
} from "./components/EChart.tsx";
export { IconButton } from "./components/IconButton.tsx";
export { Kpis } from "./components/Kpis.tsx";
export { LoadingMark, type LoadingMarkSize } from "./components/LoadingMark.tsx";
export { Notices, noticesVisible } from "./components/Notices.tsx";
export { PlotSlab, type PlotInset } from "./components/PlotSlab.tsx";
export { QueryNotesDetails, collectQueryNotes } from "./components/QueryNotes.tsx";
export { RankRows } from "./components/RankRows.tsx";
export { ReadoutCard } from "./components/ReadoutCard.tsx";
export { ScopeBadge } from "./components/ScopeBadge.tsx";
export type { CardActions, ViewActions } from "./components/ViewActions.ts";
export type {
  AxisDecimals,
  AxisFormats,
  Cell,
  ChartLegendItem,
  ChartModel,
  ChartRecordPoint,
  ChartRow,
  ChartSourceRow,
  ColumnFormat,
  ExportLink,
  NoticeViewModel,
  ObservationOccurrence,
  ObservationPeriod,
  OutputProvenance,
  PresentationBlock,
  QueryNote,
  QueryNotesViewModel,
  SeriesDef,
  SeriesDisplay,
  ShadingPaletteName,
  ShadingThresholds,
  TableColumn,
  TableHeaderPart,
  TableModel,
  TableShadingPreferences,
  TotalBand,
  TotalBandComparison,
  TotalBandMetric,
  ViewChart,
  ViewChartForm,
} from "./components/ViewModels.ts";
