import {
  hasDrilldown,
  measureTitle,
  requiredGroupBy,
  scalarLabel,
  type ViewFilter,
  type BaselineComparison,
  regroupable,
  type CrystalBoxPayload,
  explainableMeasures,
} from "@pa/kernel/protocol";
import { DefinitionHost } from "./MeasureDefinition.tsx";
import { useRunPanel } from "./use_run_panel.ts";
import { QueryActionRef } from "./control_kit.tsx";
import {
  type AnalysisSurface,
  CardEditorSheet,
  InlineSheet,
  PageEditors,
  restoreCardFocus,
  useAnalysisLayout,
} from "./CardToolbar.tsx";
import { ActionButton } from "./ActionButton.tsx";
import { BarChart3, Split } from "lucide-react";
import { useState, useId, useLayoutEffect, useMemo, useRef } from "react";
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
import { AttributionPanel, AttributionSection } from "./AttributionPanel.tsx";
import { queryControls } from "./CardControls.tsx";
import { ActionError, CardHeader } from "./CardHeader.tsx";
import { ChartStage, StageSwitches, stagePicker } from "./ChartStage.tsx";
import { BaselinePanel, ComparisonNotice, DiffBanner } from "./ComparisonView.tsx";
import { useRankingChoice } from "./controls/RankingChoice.tsx";
import { CardFooter } from "./RunBasis.tsx";
import { WorkspaceModes } from "./StageControls.tsx";
import { PlotEditor, TablePlotSelection } from "./PlotEditor.tsx";

interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  supplement?: React.ReactNode;
  /** Session drill path for this visit; defaults to empty (stateless). */
  drillPath?: readonly DrillHistoryEntry[];
  /** Opaque identity of the current visit so switching visits resets pending choices even on same `run_id`. */
  visitKey?: unknown;
  host?: CardHost;
  surface?: AnalysisSurface;
}

const BARE_HOST: CardHost = {};
const EMPTY_DRILL_PATH: readonly DrillHistoryEntry[] = [];

/**
 * A result card: an editor from one view to the next. It draws the payload, and every control it
 * offers turns into a `ViewEditPatch` handed to `host.edit`.
 */
export function CrystalBoxCard({
  payload: source,
  supplement,
  drillPath = EMPTY_DRILL_PATH,
  visitKey,
  host: provided = BARE_HOST,
  surface = { kind: "inline" },
}: CrystalBoxCardProps) {
  const payload = useCurrentPayload(source);
  const { fullscreen, toggleFullscreen, article } = useCardLayout(payload.title, provided, false);
  const baselinePanelId = useId();
  const attributionPanelId = useId();
  const visitIdentity = visitKey ?? source;
  const { host: rankingHost, decision } = useRankingChoice({
    payload,
    host: provided,
    visitKey: visitIdentity,
  });
  const { stage, table, actions } = useCardStage(payload, provided, true, !!supplement);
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
  const queryTrigger = useRef<HTMLButtonElement>(null);
  const layout = useAnalysisLayout(surface, article.ref, queryTrigger);
  const { page, tools } = layout;
  const ResultSheet = page?.Sheet ?? InlineSheet;
  const attributionTrigger = useRef<HTMLButtonElement>(null);
  const displayRef = useRef<HTMLButtonElement>(null);
  const plotting = useRef(false);
  useLayoutEffect(() => {
    if (plotting.current && (shown === "chart" || shown === "matrix")) {
      plotting.current = false;
      // Let the dismissed plot picker finish returning focus before handing it to the display menu.
      const target =
        displayRef.current ??
        (fullscreen ? article.ref.current : page?.displaySlot)?.querySelector<HTMLElement>(
          '[role="radio"][aria-checked="true"]',
        );
      queueMicrotask(() => target?.focus({ preventScroll: true }));
    }
  }, [shown, fullscreen, page?.displaySlot, article.ref]);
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
  const candidates = focus === undefined ? targets : targets.filter((c) => c.key === focus);
  const [panel, setPanel] = useState<{
    visit: unknown;
    source: CrystalBoxPayload;
    focus?: string;
    measure?: string;
  }>();
  const available = readable && explain && candidates.length > 0;
  if (
    panel &&
    (!available ||
      panel.visit !== visitIdentity ||
      panel.source !== source ||
      panel.focus !== focus)
  )
    setPanel(undefined);
  const showing = !!panel && !!available;
  const toggle = () => setPanel(panel ? undefined : { visit: visitIdentity, source, focus });
  const target =
    candidates.length === 1 ? candidates[0] : candidates.find((c) => c.key === panel?.measure);
  const comparison = payload.comparison;
  const once = comparison?.kind === "latest" || comparison?.kind === "run";
  const explore: React.ComponentProps<typeof AttributionPanel>["explore"] = (key) => {
    const { edit } = host;
    if (!edit) return {};
    const field = dimensions.find((d) => d.key === key);
    const sharedField = shared ? shared.find((d) => d.key === key) : field;
    const canGroup = field?.groupable && sharedField?.groupable && regroupable(payload);
    const required = requiredGroupBy(payload);
    const membershipOnly = host.membershipOnly || payload.controls?.membership_only;
    return {
      group: canGroup
        ? () => edit({ require_same_org_scope: true, group_by: [...new Set([...required, key])] })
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
  const drawer = tools === "drawer";
  const plot =
    control.kind === "create_plot"
      ? {
          disabled: !!host.busy,
          panel: (
            <TablePlotSelection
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
          ),
        }
      : undefined;
  const switches = (
    <StageSwitches
      actions={actions}
      triggerRef={displayRef}
      plot={drawer ? undefined : plot}
      placement={surface.kind}
    />
  );
  const query = queryControls({
    tools,
    payload,
    host,
    drillHistory,
    onDrillBack,
    hasTableSort:
      stage.presentation.mode === "chart" && shown === "table" && table.columns.length > 0,
    children: page ? (
      <>
        {switches}
        {picker}
      </>
    ) : (
      picker
    ),
  });
  const replaceStage = showing && !page;
  const bounded = surface.kind === "inline" && surface.bounded;
  const { onAttributionChange } = host;
  useLayoutEffect(() => {
    if (!showing) onAttributionChange?.(null);
  }, [showing, onAttributionChange]);
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (showing || !returning.current) return;
    returning.current = false;
    restoreCardFocus(
      () => (drawer ? queryTrigger : attributionTrigger).current ?? article.ref.current,
    );
  }, [showing, drawer, article.ref]);
  const analysis = showing && (
    <AttributionSection
      id={attributionPanelId}
      embedded={replaceStage}
      returning={returning}
      onClose={() => setPanel(undefined)}
    >
      {target?.attribution ? (
        <AttributionPanel
          initialRequest={{
            measure: target.key,
            dimensions: [target.attribution.default_dimension],
          }}
          baseRunId={payload.run_id}
          explain={explain}
          onAttributionChange={host.onAttributionChange}
          explore={host.edit && explore}
          editing={host.busy}
        />
      ) : (
        <fieldset aria-label="选择拆解指标" className="flex items-center flex-wrap gap-2">
          <span className="text-secondary">要拆解哪个指标？</span>
          {candidates.map((c) => (
            <ActionButton
              key={c.key}
              label={measureTitle(c)}
              icon={<Split />}
              onClick={() => setPanel({ visit: visitIdentity, source, focus, measure: c.key })}
            />
          ))}
        </fieldset>
      )}
      {once && host.edit && (
        <p className="text-secondary">一次性对照无法随筛选重放，调整主卡会取消该对照。</p>
      )}
    </AttributionSection>
  );
  return (
    <DefinitionHost value={host}>
      <article
        {...article}
        aria-busy={!!host.busy}
        data-trust={payload.trust_badge}
        tabIndex={-1}
        data-stage-kind={stageKind}
        data-workspace={page && true}
        data-compact-tools={drawer || undefined}
        data-surface="analysis"
      >
        <ActionError feedback={host.feedback} />
        <ResultSheet
          supplement={
            supplement || analysis ? (
              <>
                {!replaceStage && supplement}
                {analysis}
              </>
            ) : null
          }
          footer={
            <CardFooter
              payload={payload}
              copyText={host.copyText}
              recordsElsewhere={
                !replaceStage && !supplement && hasDrilldown(payload) && !host.drilldown && readable
                  ? host.openRecordsLink
                    ? "link"
                    : "hint"
                  : false
              }
              receipt={table.notice || host.feedback?.notice}
            />
          }
          heading={
            <PageEditors value={layout.setEditors}>
              <QueryActionRef value={queryTrigger}>
                <CardHeader
                  queryTrigger={queryTrigger}
                  layout={layout}
                  original={replaceStage}
                  overflow={
                    drawer && plot
                      ? [
                          ...query.overflow,
                          {
                            key: "plot",
                            label: "选列绘图",
                            popupLabel: "选择指标绘图",
                            icon: <BarChart3 />,
                            ...plot,
                          },
                        ]
                      : query.overflow
                  }
                  payload={payload}
                  host={host}
                  actions={actions}
                  settings={!replaceStage && query.settings}
                  display={
                    page ? (
                      <WorkspaceModes display={actions.display} Segmented={page.Segmented} />
                    ) : (
                      !replaceStage && switches
                    )
                  }
                  fullscreen={fullscreen}
                  onToggleFullscreen={toggleFullscreen}
                  hasRecords={!!supplement}
                  saveSource={stage.presentation.saveSource}
                  attribution={
                    available && !replaceStage
                      ? {
                          open: showing,
                          panelId: attributionPanelId,
                          toggle,
                          trigger: attributionTrigger,
                        }
                      : undefined
                  }
                >
                  {origin}
                </CardHeader>
                {decision}
                <CardEditorSheet value={drawer ? page?.EditorSheet : undefined}>
                  {!replaceStage && query.summary}
                </CardEditorSheet>
              </QueryActionRef>
            </PageEditors>
          }
        >
          <div
            data-result-body=""
            hidden={replaceStage}
            className={replaceStage ? undefined : "contents"}
          >
            <MeasureWarnings
              payload={payload}
              canGroup={!!host.edit && regroupable(payload) && dimensions.some((d) => d.groupable)}
            />
            <ChartStage
              actions={actions}
              hasRecords={!!supplement}
              payload={payload}
              host={host}
              scene={{ kind: "analysis", fullscreen, bounded }}
              summary={false}
              canRemoveFilters={!!host.edit && !!payload.view_spec.filters?.length}
              stage={stage}
              table={table}
              drills={host.busy ? [] : allDrills(payload, host)}
              onDrillGroup={onDrillGroup}
            />
            <StageNotes payload={payload} stage={stage} />
            {payload.comparison && <ComparisonNotice comparison={payload.comparison} />}
          </div>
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
        </ResultSheet>
      </article>
      {/* 更新中的 article 会延迟播报其内部的实时区域。 */}
      <span role="status" aria-label={host.opening ? "打开进度" : "重算进度"} className="sr-only">
        {host.opening
          ? "正在打开新卡片，当前显示上一张卡片。"
          : host.busy
            ? (host.busyLabel ?? "正在重算，仍显示上次结果")
            : ""}
      </span>
    </DefinitionHost>
  );
}
