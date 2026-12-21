import type {
  BaselineComparison,
  ClockSpec,
  CrystalAgentHandoff,
  CrystalDimensionOption,
  CrystalBoxPayload,
  Scalar,
  ViewFilter,
} from "@pa/kernel/protocol";
import { type ReactNode, useId } from "react";
import { CardHeader, GovernanceStrip, ActionFeedback, TileCaliber } from "./CardHeader.tsx";
import { ComparisonPanel, BaselinePanel, DiffBanner } from "./ComparisonView.tsx";
import { CardControls } from "./CardControls.tsx";
import { ChartStage } from "./ChartStage.tsx";
import { CaliberDrawer } from "./CaliberDrawer.tsx";

export type CrystalDrillCell = { coordinates: Record<string, Scalar>; clockLabel?: string };

export interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  /** `tile`: lightweight executive mode for dashboard/report tiles (no double frame/header/vintage spam). */
  variant?: "default" | "tile";
  /** In `tile` variant, controls whether the interactive CardControls is revealed. */
  showControls?: boolean;
  fullscreen?: boolean;
  tileCaliberInHeader?: boolean;
  onToggleFullscreen?: () => void;
  onDrilldown?: (cell: CrystalDrillCell) => void;
  onEditParam?: (name: string, value: unknown) => void;
  onEditClock?: (clock: ClockSpec) => void;
  /** Available Chinese grouping dimensions for this card; falls back to payload columns when omitted. */
  dimensionOptions?: readonly CrystalDimensionOption[];
  /** Unified group-by edit handler supporting both certified single metrics and multi-metric Views. */
  onEditGroupBy?: (groupBy: string[]) => void;
  /** Active view filters rendered as Chinese chips on the card. */
  activeFilters?: readonly ViewFilter[];
  onRemoveFilter?: (index: number) => void;
  /** Enables clicking an org-hierarchy dimension value to drill into its next child level. */
  drillableDimension?: { columnKey: string; nextTitle: string };
  onDrillGroup?: (columnKey: string, value: string) => void;
  /** Optional rich clock picker control (e.g. visual month/range picker supplied by the web console). */
  clockControl?: ReactNode;
  /** A host request for this card is in flight; the current result stays on screen. */
  busy?: boolean;
  actionError?: string | null;
  onDismissActionError?: () => void;
  actionNotice?: string | null;
  baseline?: BaselineComparison | null;
  baselineLoading?: boolean;
  baselineError?: string | null;
  /** Toggles the certified-baseline comparison of a derived card. */
  onCompareBaseline?: () => void;
  onAskAgent?: (context: CrystalAgentHandoff) => void;
  onExportCsv?: () => void;
}

export function CrystalBoxCard({
  payload,
  variant = "default",
  showControls,
  fullscreen = false,
  tileCaliberInHeader,
  onToggleFullscreen,
  onDrilldown,
  onEditParam,
  onEditClock,
  dimensionOptions,
  onEditGroupBy,
  activeFilters,
  onRemoveFilter,
  drillableDimension,
  onDrillGroup,
  clockControl,
  busy = false,
  actionError,
  onDismissActionError,
  actionNotice,
  baseline,
  baselineLoading = false,
  baselineError,
  onCompareBaseline,
  onAskAgent,
  onExportCsv,
}: CrystalBoxCardProps) {
  const baselinePanelId = useId();
  const compareBaseline =
    payload.trust_badge === "derived" && payload.comparison?.kind !== "baseline"
      ? onCompareBaseline
      : undefined;
  const baselineOpen =
    compareBaseline !== undefined && (!!baseline || baselineLoading || !!baselineError);
  const isTile = variant === "tile";
  const editable =
    (showControls ?? !isTile) &&
    Boolean(
      onEditClock ||
        onEditParam ||
        onEditGroupBy ||
        clockControl ||
        onAskAgent ||
        payload.param_defs.length > 0 ||
        (activeFilters ?? payload.view_spec?.filters ?? []).length > 0,
    );
  return (
    <article
      aria-busy={busy}
      data-trust={isTile ? payload.trust_badge : undefined}
      className={
        isTile
          ? "flex flex-col gap-2.5 text-primary"
          : "flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 text-primary"
      }
    >
      {!isTile && (
        <CardHeader
          payload={payload}
          clockControl={clockControl}
          fullscreen={fullscreen}
          onToggleFullscreen={onToggleFullscreen}
          busy={busy}
          onExportCsv={onExportCsv}
        />
      )}
      <ActionFeedback error={actionError} notice={actionNotice} onDismiss={onDismissActionError} />
      {(payload.diff?.changed || compareBaseline) && (
        <DiffBanner
          diff={payload.diff}
          baselineOpen={baselineOpen}
          baselinePanelId={baselinePanelId}
          busy={busy}
          onCompareBaseline={compareBaseline}
        />
      )}
      <GovernanceStrip payload={payload} compact={isTile} />
      {isTile && !tileCaliberInHeader && (
        <div className="self-end">
          <TileCaliber payload={payload} />
        </div>
      )}
      {editable && (
        <CardControls
          payload={payload}
          busy={busy}
          dimensionOptions={dimensionOptions}
          onEditGroupBy={onEditGroupBy}
          activeFilters={activeFilters}
          onRemoveFilter={onRemoveFilter}
          clockControl={clockControl}
          onEditParam={onEditParam}
          onEditClock={onEditClock}
          onAskAgent={onAskAgent}
        />
      )}
      <ChartStage
        key={payload.run_id}
        payload={payload}
        variant={variant}
        fullscreen={fullscreen}
        busy={busy}
        onDrilldown={onDrilldown}
        onDrillGroup={onDrillGroup}
        drillableDimension={drillableDimension}
      />
      {payload.comparison && <ComparisonPanel payload={payload} comparison={payload.comparison} />}
      {baselineOpen && (
        <BaselinePanel
          id={baselinePanelId}
          payload={payload}
          baseline={baseline}
          loading={baselineLoading}
          error={baselineError}
        />
      )}
      {!isTile && <CaliberDrawer payload={payload} />}
    </article>
  );
}
