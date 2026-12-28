import {
  hasDrilldown,
  requiredGroupBy,
  scalarLabel,
  type ViewFilter,
  type BaselineComparison,
  regroupable,
  type CrystalBoxPayload,
  explainableMeasures,
} from "@pa/kernel/protocol";
import { DefinitionHost } from "./MeasureDefinition.tsx";
import { quietButton } from "./control_kit.tsx";
import { useRunPanel } from "./use_run_panel.ts";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { AttributionPanel } from "./AttributionPanel.tsx";
import { CardControls } from "./CardControls.tsx";
import { ActionFeedback, CardHeader } from "./CardHeader.tsx";
import { ChartStage, StageSwitches, stagePicker } from "./ChartStage.tsx";
import { BaselinePanel, ComparisonNotice, DiffBanner } from "./ComparisonView.tsx";
import { useRankingChoice } from "./controls/RankingChoice.tsx";
import { CardFooter } from "./RunBasis.tsx";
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
  const { stage, table, actions } = useCardStage(payload, provided, true);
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
  const shared = payload.controls?.dimensions;
  const baseline = useRunPanel<BaselineComparison>(
    payload.run_id,
    "官方指标暂时算不出来，请重试。",
  );
  const comparesBaseline =
    compareBaseline && payload.trust_badge === "derived" && payload.comparison?.kind !== "baseline";
  const readable = stage.presentation.capabilities.has_readable_figure;
  const stageKind = stage.presentation.stageKind;
  const targets = explainableMeasures(payload);
  const focus = stage.presentation.focus;
  const target = focus !== undefined ? targets.find((c) => c.key === focus) : targets[0];
  const measure = target?.key;
  const initialDimension = target?.attribution?.default_dimension;
  const [panel, setPanel] = useState<{
    visit: unknown;
    source: CrystalBoxPayload;
    measure: string;
  }>();
  const available = readable && explain && measure !== undefined && initialDimension;
  if (
    panel &&
    (!available ||
      panel.visit !== visitIdentity ||
      panel.source !== source ||
      panel.measure !== measure)
  )
    setPanel(undefined);
  const showing = !!panel && !!available;
  const toggle = () =>
    setPanel(panel || !measure ? undefined : { visit: visitIdentity, source, measure });
  const comparison = payload.comparison;
  const once = comparison?.kind === "latest" || comparison?.kind === "run";
  const explore: React.ComponentProps<typeof AttributionPanel>["explore"] = (key) => {
    const { edit } = host;
    if (!edit || host.busy) return {};
    const field = dimensions.find((d) => d.key === key);
    const sharedField = shared ? shared.find((d) => d.key === key) : field;
    const canGroup = field?.groupable && sharedField?.groupable && regroupable(payload);
    const required = requiredGroupBy(payload);
    const membershipOnly = host.membershipOnly || payload.controls?.membership_only;
    return {
      group: canGroup
        ? () => {
            setPanel(undefined);
            edit({ require_same_org_scope: true, group_by: [...new Set([...required, key])] });
          }
        : undefined,
      filter: (value) => {
        if (
          !field ||
          !sharedField ||
          once ||
          comparison?.slice?.filters !== undefined ||
          (membershipOnly && value === null)
        )
          return;
        return () => {
          const appliedFilter: ViewFilter =
            value === null ? { column: key, op: "is_null" } : { column: key, op: "eq", value };
          const entry: DrillHistoryEntry = {
            kind: "filter",
            valueLabel: scalarLabel(value),
            appliedFilter,
          };
          edit(
            {
              require_same_org_scope: true,
              filters: [...(payload.view_spec.filters ?? []), appliedFilter],
            },
            undefined,
            (next) => pruneDrillHistory([...drillHistory, entry], next),
          );
        };
      },
    };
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
            !showing && (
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
            )
          }
          onToggleFullscreen={toggleFullscreen}
          saveSource={stage.presentation.saveSource}
          attribution={
            available ? { open: showing, panelId: attributionPanelId, toggle } : undefined
          }
        >
          {origin}
        </CardHeader>
        {decision}
        <ActionFeedback feedback={{ ...host.feedback, notice: undefined }} />
        {showing ? (
          <section
            id={attributionPanelId}
            aria-label="归因拆解"
            data-attribution="panel"
            className="min-w-0 shrink-0 space-y-2 text-xs"
          >
            <button type="button" className={quietButton} onClick={toggle}>
              返回主卡
            </button>
            <AttributionPanel
              initialRequest={{ measure, dimensions: [initialDimension] }}
              baseRunId={payload.run_id}
              explain={explain}
              explore={host.edit && explore}
            />
            {once && host.edit && (
              <p className="text-secondary">一次性对照无法随筛选重放，调整主卡会取消该对照。</p>
            )}
          </section>
        ) : (
          <>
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
          </>
        )}
        {baseline.open && compareBaseline && (
          <BaselinePanel
            id={baselinePanelId}
            payload={payload}
            baseline={baseline.data}
            loading={baseline.loading}
            error={baseline.error}
            onRetry={() => baseline.retry(compareBaseline)}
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
