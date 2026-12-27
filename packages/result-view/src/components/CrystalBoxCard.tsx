import {
  hasDrilldown,
  type AttributionPayload,
  type BaselineComparison,
  regroupable,
  type CrystalBoxPayload,
  explainableMeasures,
} from "@pa/kernel/protocol";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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

type Panel<T> = {
  scope: string;
  target?: string;
  open: boolean;
  loading: boolean;
  data?: T;
  error?: string;
};

/** A panel opened on request: fetched on first opening, then kept for the same run and target. */
function useRunPanel<T>(runId: string, failure: string, target?: string) {
  const scope = JSON.stringify([runId, target]);
  const [state, setState] = useState<Panel<T> | null>(null);
  const request = useRef<AbortController | null>(null);
  const retry = useRef<() => void>(() => {});
  if (state && state.scope !== scope) setState(null);
  const current = state?.scope === scope ? state : null;
  const { open = false, loading = false, data, error } = current ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: 运行或默认归因指标变化时中止在途请求
  useEffect(() => () => request.current?.abort(), [scope]);
  function load(fetch: (signal: AbortSignal) => Promise<T>, requested = target) {
    retry.current = () => load(fetch, requested);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setState({ scope, target: requested, open: true, loading: true });
    fetch(signal).then(
      (next) => {
        if (!signal.aborted)
          setState({ scope, target: requested, open: true, loading: false, data: next });
      },
      (reason: unknown) => {
        if (signal.aborted) return;
        const error = reason instanceof Error && reason.message ? reason.message : failure;
        setState({ scope, target: requested, open: true, loading: false, error });
      },
    );
  }
  function toggle(fetch: (signal: AbortSignal) => Promise<T>) {
    if (!open && !data) return load(fetch);
    request.current?.abort();
    setState(
      current?.target === target ? { scope, target, open: !open, loading: false, data } : null,
    );
  }
  return { open, loading, data, error, load, toggle, retry: () => retry.current() };
}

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
      displayRef.current?.focus({ preventScroll: true });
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
    <>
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
          display={<StageSwitches actions={actions} triggerRef={displayRef} />}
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
          payload={payload}
          host={host}
          drillHistory={drillHistory}
          onDrillBack={onDrillBack}
        >
          {picker}
        </CardControls>
        <MeasureWarnings
          payload={payload}
          canGroup={regroupable(payload) && dimensions.some((d) => d.groupable)}
        />
        <ChartStage
          payload={payload}
          host={host}
          scene={{ kind: "analysis", fullscreen }}
          summary={false}
          canRemoveFilters={!!host.edit && !!payload.view_spec.filters?.length}
          createPlot={
            control.kind === "create_plot" && (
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
            )
          }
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
          recordsElsewhere={hasDrilldown(payload) && !host.drilldown && readable}
          receipt={table.notice || host.feedback?.notice}
        />
      </article>
      {/* 更新中的 article 会延迟播报其内部的实时区域。 */}
      <span role="status" aria-label="重算进度" className="sr-only">
        {host.busy ? "正在重算…" : ""}
      </span>
    </>
  );
}
