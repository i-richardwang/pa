export { similarSwatch } from "./compiler/color.ts";
export { ChartStyleSample } from "./components/EChart.tsx";
export {
  ChartStyleProvider,
  STANDARD_STYLE,
  CHART_PALETTES,
  resolveChartStyle,
  type ChartStyle,
} from "./chart_config.ts";
export {
  applyDocumentTheme,
  getThemePreference,
  setThemePreference,
  type ThemePreference,
} from "./theme/theme_store.ts";
export { usePopupSession } from "./theme/popup_motion.ts";
export { useDarkTheme } from "./theme/use_dark_theme.ts";
export {
  type CardHost,
  type AttributionFocus,
  type ReadingCardHost,
  type CardVisit,
  cardVisit,
  recordLabel,
  type CrystalDrillCell,
  type CurrentPlot,
  type DrillHistoryEntry,
  type NonEmptySaveOptions,
  type SaveOption,
  type SavePlan,
  type SaveRequest,
  type SaveSource,
  type SaveTarget,
  type ViewEditPatch,
} from "./card_host.ts";
export { orgScopeLabel } from "./view_edit.ts";
export {
  buildOrgDirectoryModel,
  countVisibleOrgRows,
  hasSelectedAncestor,
  isNodeExplicitlySelected,
  ORG_HISTORY_ATTRIBUTION_NOTE,
  representedOrgOf,
  searchOrgTree,
  visibleOrgRows,
} from "./org_directory_model.ts";
export { LoadingMark, ProgressNote } from "./components/LoadingMark.tsx";
export { compareSummary } from "./components/ComparisonView.tsx";
export { clockSummary } from "@pa/kernel/protocol";
export { paramPlaceholder, parseParamText } from "./compiler/crystal_live.ts";
export {
  defaultPresentationOf,
  planSavePresentation,
} from "./compiler/stage_presentation.ts";
export { tableColumns } from "./compiler/table_columns.ts";
export { SIGN_TONE } from "./components/sign_tone.ts";
export { viewOption, type ViewVisual } from "./components/ViewSwitch.tsx";
export { AttributionCard } from "./components/AttributionCard.tsx";
export { AttributionPanel } from "./components/AttributionPanel.tsx";
export type {
  AnalysisPage,
  QueryDrawerProps,
  QuerySheetProps,
} from "./components/CardToolbar.tsx";
export { RECORD_BLOCK_TEXT } from "./components/RunBasis.tsx";
export { CrystalBoxCard } from "./components/CrystalBoxCard.tsx";
export type { ResultFrame, ResultSurface } from "./scene.ts";
export { TileCaliber } from "./components/CardHeader.tsx";
export { TRUST } from "./components/trust.ts";
export { DefinitionView } from "./components/DefinitionView.tsx";
export { ReadingView } from "./components/ReadingView.tsx";
export { MetricChanges, RecipeDiffView } from "./components/RecipeDiffView.tsx";
export { ReadingCard, RecordConditions, type ReadingCardProps } from "./components/ReadingCard.tsx";

export { CopyButton } from "./components/CopyButton.tsx";
export { MenuPanel } from "./components/CardMenu.tsx";
export { PanelBackSlot } from "./components/CardPopup.tsx";
export { usePanelNavigation } from "./components/use_panel_navigation.ts";
export { GroupPicker } from "./components/controls/GroupPanel.tsx";

export { RecordLinks } from "./components/RecordLinks.tsx";
