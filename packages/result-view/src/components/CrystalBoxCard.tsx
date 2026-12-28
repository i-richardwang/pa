import {
  hasDrilldown,
  type AttributionPayload,
  type BaselineComparison,
  regroupable,
  type CrystalBoxPayload,
  explainableMeasures,
} from "@pa/kernel/protocol";
import { DefinitionHost } from "./MeasureDefinition.tsx";
import { useRunPanel } from "./use_run_panel.ts";
import { useId, useLayoutEffect, useMemo, useRef } from "react";
import type { CardHost } from "../card_host.ts";
import {
  useCurrentPayload,
  useCardLayout,
  useCardStage,
  MeasureWarnings,
  StageNotes,
} from "./CardSurface.tsx";
import {
  allDrills,
  type DrillBack,
  type DrillHistoryEntry,
  drillPatch,
  type DrillValue,
  type OrgDrill,
  pruneDrillHistory,
  recordDrillHistory,
} from "../view_edit.ts";
import { AttributionSection } from "./AttributionPanel.tsx";
import { CardControls } from "./CardControls.tsx";
import { ActionFeedback, CardHeader } from "./CardHeader.tsx";
import { ChartStage, StageSwitches, stagePicker } from "./ChartStage.tsx";
import { BaselinePanel, ComparisonNotice, DiffBanner } from "./ComparisonView.tsx";
import { useRankingChoice } from "./controls/RankingChoice.tsx";
import { CardFooter } from "./RunBasis.tsx";
import type { ResultActions } from "./StageControls.tsx";
import { PlotEditor, TablePlotPicker } from "./PlotEditor.tsx";

interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  /** Session drill path for this visit; defaults to empty (stateless). */
  drillPath?: readonly DrillHistoryEntry[];
  /** Opaque identity of the current visit so switching visits resets pending choices even on same `run_id`. */
  visitKey?: unknown;
  host?: CardHost;
}

const BARE_HOST: CardHost = {};
const EMPTY_DRILL_PATH: readonly DrillHistoryEntry[] = [];

/**
 * A result card: an editor from one view to the next. It draws the payload, and every control it
 * offers turns into a `ViewEditPatch` handed to `host.edit`.
 */
export function CrystalBoxCard({
  payload: source,
  drillPath = EMPTY_DRILL_PATH,
  visitKey,
  host: provided = BARE_HOST,
}: CrystalBoxCardProps) {
  const payload = useCurrentPayload(source);
  const { fullscreen, toggleFullscreen, article } = useCardLayout(
    payload.title,
    provided.fullscreen,
    false,
  );
  const baselinePanelId = useId();
  const attributionPanelId = useId();
  const visitIdentity = visitKey ?? source;
  const { host: rankingHost, decision } = useRankingChoice({
    payload,
    host: provided,
    visitKey: visitIdentity,
  });
  const { stage, table, actions: displayActions } = useCardStage(payload, provided, true);
  const drillHistory = useMemo(() => pruneDrillHistory(drillPath, payload), [drillPath, payload]);
  // Non-drill edits preserve any still-valid drill entries on the new visit and prune invalidated ones.
  const host: CardHost = rankingHost.edit
    ? {
        ...rankingHost,
        edit: (patch, choose, nextDrillPath) =>
          rankingHost.edit!(
            patch,
            choose,
            nextDrillPath ?? ((next) => pruneDrillHistory(drillHistory, next)),
          ),
      }
    : rankingHost;
  const onDrillGroup = host.edit
    ? (drill: OrgDrill, value: DrillValue | null) => {
        const patch = drillPatch(payload, drill, value, host.orgDirectory);
        const nextHistory = recordDrillHistory(drillHistory, payload, drill, value, host);
        rankingHost.edit?.(patch, undefined, (next) => pruneDrillHistory(nextHistory, next));
      }
    : undefined;
  const onDrillBack = host.edit
    ? (back: DrillBack) => {
        rankingHost.edit?.(back.patch, undefined, (next) => pruneDrillHistory(drillHistory, next));
      }
    : undefined;
  const { shown, measureControl: control } = stage.presentation;
  const displayRef = useRef<HTMLButtonElement>(null);
  const plotting = useRef(false);
  useLayoutEffect(() => {
    if (plotting.current && (shown === "chart" || shown === "matrix")) {
      plotting.current = false;
      // Let the dismissed plot picker finish returning focus before handing it to the display menu.
      queueMicrotask(() => displayRef.current?.focus({ preventScroll: true }));
    }
  }, [shown]);
  const { compareBaseline, explain } = host;
  const dimensions = host.dimensions ?? payload.controls?.dimensions ?? [];
  const baseline = useRunPanel<BaselineComparison>(
    payload.run_id,
    "官方指标暂时算不出来，请重试。",
  );
  const comparesBaseline =
    compareBaseline && payload.trust_badge === "derived" && payload.comparison?.kind !== "baseline";
  const readable = stage.presentation.capabilities.has_readable_figure;
  const stageKind = stage.presentation.stageKind;
  const targets = explainableMeasures(payload, { dimensions });
  /** The measure being read, or the first explainable one: an attribution breaks down one at a time. */
  const focus = stage.presentation.focus;
  const measure = focus !== undefined ? targets.find((c) => c.key === focus)?.key : targets[0]?.key;
  const attribution = useRunPanel<AttributionPayload>(
    payload.run_id,
    "无法完成归因拆解。",
    measure,
  );
  const actions: ResultActions = {
    ...displayActions,
    explain:
      readable && explain && measure !== undefined
        ? () => attribution.toggle((signal) => explain({ measure }, signal))
        : undefined,
  };

  const origin = (payload.diffs?.length || comparesBaseline) && (
    <DiffBanner
      key={payload.run_id}
      diffs={payload.diffs}
      reading={payload.reading}
      baseline={
        comparesBaseline
          ? {
              open: baseline.open,
              panelId: baselinePanelId,
              busy: host.busy,
              toggle: () => baseline.toggle(compareBaseline),
            }
          : undefined
      }
    />
  );
  const picker = stagePicker(
    payload,
    host.busy,
    stage,
    false,
    control.kind === "chart_measure" && control.selection === "editor" ? (
      <PlotEditor control={control} disabled={!!host.busy} dispatch={stage.dispatch} />
    ) : null,
  );
  return (
    <DefinitionHost value={host}>
      <article
        {...article}
        aria-busy={!!host.busy}
        data-trust={payload.trust_badge}
        data-stage-kind={stageKind}
        data-surface="analysis"
      >
        <CardHeader
          payload={payload}
          host={host}
          actions={actions}
          fullscreen={fullscreen}
          display={
            <>
              {control.kind === "create_plot" && (
                <TablePlotPicker
                  key={payload.run_id}
                  payload={payload}
                  state={stage.state}
                  control={control}
                  disabled={!!host.busy}
                  dispatch={(action) => {
                    plotting.current = true;
                    stage.dispatch(action);
                  }}
                />
              )}
              <StageSwitches actions={actions} triggerRef={displayRef} />
            </>
          }
          onToggleFullscreen={toggleFullscreen}
          saveSource={stage.presentation.saveSource}
          attribution={
            actions.explain
              ? {
                  open: attribution.open,
                  panelId: attributionPanelId,
                  toggle: actions.explain,
                }
              : undefined
          }
        >
          {origin}
        </CardHeader>
        {decision}
        <ActionFeedback feedback={{ ...host.feedback, notice: undefined }} />
        <CardControls
          hasTableSort={
            stage.presentation.mode === "chart" && shown === "table" && table.columns.length > 0
          }
          payload={payload}
          host={host}
          drillHistory={drillHistory}
          onDrillBack={onDrillBack}
        >
          {picker}
        </CardControls>
        <MeasureWarnings
          payload={payload}
          canGroup={!!host.edit && regroupable(payload) && dimensions.some((d) => d.groupable)}
        />
        <ChartStage
          payload={payload}
          host={host}
          scene={{ kind: "analysis", fullscreen }}
          summary={false}
          canRemoveFilters={!!host.edit && !!payload.view_spec.filters?.length}
          stage={stage}
          table={table}
          drills={host.busy ? [] : allDrills(payload, host)}
          onDrillGroup={onDrillGroup}
        />
        <StageNotes payload={payload} stage={stage} />
        {payload.comparison && <ComparisonNotice comparison={payload.comparison} />}
        {baseline.open && (
          <BaselinePanel
            id={baselinePanelId}
            payload={payload}
            baseline={baseline.data}
            loading={baseline.loading}
            error={baseline.error}
            onRetry={baseline.retry}
          />
        )}
        {actions.explain && explain && attribution.open && (
          <AttributionSection
            id={attributionPanelId}
            attribution={attribution.data}
            loading={attribution.loading}
            error={attribution.error}
            onRetry={attribution.retry}
            onMeasure={(measure) =>
              attribution.load((signal) => explain({ measure }, signal), measure)
            }
          />
        )}
        <CardFooter
          payload={payload}
          copyText={host.copyText}
          recordsElsewhere={
            hasDrilldown(payload) && !host.drilldown && readable
              ? host.openRecordsLink
                ? "link"
                : "hint"
              : false
          }
          receipt={table.notice || host.feedback?.notice}
        />
      </article>
      {/* 更新中的 article 会延迟播报其内部的实时区域。 */}
      <span role="status" aria-label={host.opening ? "打开进度" : "重算进度"} className="sr-only">
        {host.opening ? "正在打开新卡片，当前显示上一张卡片。" : host.busy ? "正在重算…" : ""}
      </span>
    </DefinitionHost>
  );
}
