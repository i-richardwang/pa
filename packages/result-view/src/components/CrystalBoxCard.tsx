import {
  hasDrilldown,
  type AttributionPayload,
  type BaselineComparison,
  comparisonGaps,
  degenerateMeasures,
  regroupable,
  currentColumns,
  type CrystalBoxPayload,
  explainableMeasures,
} from "@pa/kernel/protocol";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ResultFrame, ResultSurface } from "../scene.ts";
import type { CardHost } from "../card_host.ts";
import { useEscapeLayer } from "../theme/dismiss.ts";
import { useModalSurface } from "../theme/modal_surface.ts";
import {
  type DrillBack,
  type DrillHistoryEntry,
  drillPatch,
  type DrillValue,
  type OrgDrill,
  pruneDrillHistory,
  recordDrillHistory,
} from "../view_edit.ts";
import { AttributionSection } from "./AttributionPanel.tsx";
import { ActiveConditions, CardControls } from "./CardControls.tsx";
import { ActionFeedback, CardHeader, ResultNotes } from "./CardHeader.tsx";
import { ChartStage, StageSwitches, stagePicker, useStage } from "./ChartStage.tsx";
import { BaselinePanel, ComparisonNotice, DiffBanner } from "./ComparisonView.tsx";
import { useRankingChoice } from "./controls/RankingChoice.tsx";
import { CardFooter } from "./RunBasis.tsx";
import { useTableView } from "./table_view.ts";

interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  /** Session drill path for this visit; defaults to empty (stateless). */
  drillPath?: readonly DrillHistoryEntry[];
  /** Opaque identity of the current visit so switching visits resets pending choices even on same `run_id`. */
  visitKey?: unknown;
  /** What the surface showing the card lends it; a bare card is read-only. */
  host?: CardHost;
  /** Embedded frames provide their own title and actions. Legacy hosts use default / tile. */
  variant?: ResultFrame | "default" | "tile";
  /** Whether the query controls are shown; a tile hides them until asked. */
  controls?: boolean;
  /**
   * The element of a tile's frame that takes the card's own switches, `null` until it is mounted.
   * Left out, a tile shows them over its corner when it is pointed at.
   */
  tools?: HTMLElement | null;
  /** A board can keep the active measure next to the period in its own header. */
  pickerSlot?: HTMLElement | null;
  /** Controlled full screen, for a frame that offers its own way in. */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

const BARE_HOST: CardHost = {};
const EMPTY_DRILL_PATH: readonly DrillHistoryEntry[] = [];

type Panel<T> = { runId: string; open: boolean; loading: boolean; data?: T; error?: string };

/** A panel opened on request: fetched on first opening, then kept for the run it is about. */
function useRunPanel<T>(runId: string, failure: string) {
  const [state, setState] = useState<Panel<T> | null>(null);
  const request = useRef<AbortController | null>(null);
  const asked = useRef<((signal: AbortSignal) => Promise<T>) | null>(null);
  if (state && state.runId !== runId) setState(null);
  const current = state?.runId === runId ? state : null;
  const { open = false, loading = false, data, error } = current ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: 在途请求只属于发起它的那次运行，换了运行即中止
  useEffect(() => () => request.current?.abort(), [runId]);
  /** What is on screen stays until the answer replaces it. */
  function load(fetch: (signal: AbortSignal) => Promise<T>) {
    asked.current = fetch;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setState({ runId, open: true, loading: true, data });
    fetch(signal).then(
      (next) => {
        if (!signal.aborted) setState({ runId, open: true, loading: false, data: next });
      },
      (reason: unknown) => {
        if (signal.aborted) return;
        const error = reason instanceof Error && reason.message ? reason.message : failure;
        setState({ runId, open: true, loading: false, data, error });
      },
    );
  }
  function toggle(fetch: (signal: AbortSignal) => Promise<T>) {
    if (!open && !data) return load(fetch);
    request.current?.abort();
    setState({ runId, open: !open, loading: false, data });
  }
  const retry = () => {
    if (asked.current) load(asked.current);
  };
  return { open, loading, data, error, load, toggle, retry };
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
  variant = "analysis",
  controls,
  tools,
  pickerSlot,
  expanded,
  onExpandedChange,
}: CrystalBoxCardProps) {
  const payload = useMemo(() => {
    const columns = currentColumns(source);
    return columns === source.columns ? source : { ...source, columns };
  }, [source]);
  const root = useRef<HTMLElement>(null);
  const baselinePanelId = useId();
  const attributionPanelId = useId();
  const visitIdentity = visitKey ?? source;
  const { host: rankingHost, decision } = useRankingChoice({
    payload,
    host: provided,
    visitKey: visitIdentity,
  });
  const stage = useStage(payload);
  const table = useTableView(payload);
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
  const [selfExpanded, setSelfExpanded] = useState(false);
  const hosted = host.fullscreen;
  // 全屏只切换同一节点的布局，卡片内的视图、度量、排序、搜索与读数都留在原处。
  const overlay = !hosted && (expanded ?? selfExpanded);
  const fullscreen = hosted?.active ?? overlay;
  const setOverlay = onExpandedChange ?? setSelfExpanded;
  const toggleFullscreen = hosted ? hosted.toggle : () => setOverlay(!overlay);
  const frame = variant === "tile" ? "standard" : variant === "default" ? "analysis" : variant;
  const isTile = frame !== "analysis" && !fullscreen;
  const fill = isTile || fullscreen;
  const { compareBaseline, explain } = host;
  const dimensions = host.dimensions ?? payload.controls?.dimensions ?? [];
  const baseline = useRunPanel<BaselineComparison>(
    payload.run_id,
    "官方指标暂时算不出来，请重试。",
  );
  const comparesBaseline =
    compareBaseline && payload.trust_badge === "derived" && payload.comparison?.kind !== "baseline";
  const attribution = useRunPanel<AttributionPayload>(payload.run_id, "无法完成归因拆解。");
  const readable = stage.presentation.capabilities.has_readable_figure;
  const { fields, rows } = table.projection;
  const exportable =
    readable ||
    [...fields].some(
      ([key, field]) =>
        field.value === "reference" &&
        rows.some((row) => !row[key]?.suppressed && row[key]?.value != null),
    );
  const stageKind = stage.presentation.stageKind;
  const targets = explainableMeasures(payload, { dimensions });
  /** The measure being read, or the first explainable one: an attribution breaks down one at a time. */
  const focus = stage.presentation.focus;
  const measure = focus !== undefined ? targets.find((c) => c.key === focus)?.key : targets[0]?.key;
  const explains = readable && explain && measure !== undefined;

  useModalSurface(overlay, root);
  useEscapeLayer("fullscreen", overlay, root, () => setOverlay(false));

  const { shown, compiled } = stage.presentation;
  const surface: ResultSurface = !isTile
    ? "analysis"
    : shown === "kpi" &&
        payload.rows.length === 1 &&
        payload.columns.filter((column) => column.role === "measure").length === 1
      ? "summary"
      : frame;
  const origin = (payload.diffs?.length || comparesBaseline) && (
    <DiffBanner
      key={payload.run_id}
      compact={isTile}
      diffs={payload.diffs}
      reading={payload.reading}
      baselineOpen={baseline.open}
      baselinePanelId={baselinePanelId}
      busy={host.busy}
      onCompareBaseline={comparesBaseline ? () => baseline.toggle(compareBaseline) : undefined}
    />
  );
  // A figure carries its difference and names what it is held against.
  const inlineDelta = shown === "kpi" && !!payload.comparison?.comparable;
  const compared =
    isTile &&
    inlineDelta &&
    !payload.comparison?.suppressed_delta_count &&
    !comparisonGaps(payload.comparison!);
  const controlled = controls ?? !isTile;
  const inCaption = isTile && !controlled && !!pickerSlot;
  const picker = stagePicker(payload, host, stage, inCaption);
  const layout = overlay
    ? "fixed inset-0 z-40 flex flex-col gap-4 overflow-auto overscroll-contain bg-surface-primary p-4 outline-none sm:p-6"
    : isTile
      ? "pa-result-tile flex h-full min-h-0 flex-col gap-1"
      : `flex flex-col gap-3 p-4 sm:p-5 pa-result-sheet ${fullscreen ? "h-full min-h-0 overflow-auto" : ""}`;
  return (
    <>
      <article
        ref={root}
        aria-busy={!!host.busy}
        data-trust={payload.trust_badge}
        data-stage-kind={stageKind}
        data-surface={surface}
        className={`group/card ${layout} text-primary`}
        {...(overlay && {
          role: "dialog",
          "aria-modal": true,
          "aria-label": `${payload.title} · 全屏预览`,
          tabIndex: -1,
        })}
      >
        {!isTile && (
          <CardHeader
            payload={payload}
            host={exportable ? host : { ...host, exportCsv: undefined }}
            fullscreen={fullscreen}
            display={readable && <StageSwitches stage={stage} />}
            onToggleFullscreen={toggleFullscreen}
            onCopyTable={
              exportable && host.copyText && shown === "table"
                ? () => void table.copy(host.copyText!)
                : undefined
            }
            saveSource={stage.presentation.saveSource}
            attribution={
              explains
                ? {
                    open: attribution.open,
                    panelId: attributionPanelId,
                    toggle: () => attribution.toggle((signal) => explain({ measure }, signal)),
                  }
                : undefined
            }
          >
            {origin}
          </CardHeader>
        )}
        {!controlled && <ActiveConditions payload={payload} tile={isTile} />}
        {decision}
        <ActionFeedback feedback={{ ...host.feedback, notice: undefined }} />
        {controlled && (
          <CardControls
            payload={payload}
            host={host}
            drillHistory={drillHistory}
            onDrillBack={onDrillBack}
          >
            {!isTile && picker}
          </CardControls>
        )}
        {degenerateMeasures(payload).map(({ measure, title, reason, operation, whole_measure }) => (
          <p key={measure + operation} className="text-xs text-secondary" data-degenerate>
            「{title}」{reason}。
            {whole_measure &&
            operation === "/" &&
            regroupable(payload) &&
            (host.dimensions ?? payload.controls?.dimensions)?.some((d) => d.groupable)
              ? "选择分组可查看各组占比。"
              : null}
          </p>
        ))}
        {inCaption && picker && createPortal(picker, pickerSlot)}
        <ChartStage
          payload={payload}
          host={host}
          surface={surface}
          fill={fill}
          picker={!inCaption && (!controlled || isTile) && picker}
          tools={tools}
          stage={stage}
          table={table}
          onDrillGroup={onDrillGroup}
        />
        <ResultNotes
          payload={payload}
          measure={
            shown === "chart"
              ? compiled?.activeMeasureKey
              : shown === "matrix"
                ? stage.presentation.matrix?.activeMeasure.key
                : undefined
          }
          starred={shown === "chart" ? compiled?.chart.censored : undefined}
        />
        {payload.comparison && !compared && <ComparisonNotice comparison={payload.comparison} />}
        {isTile && origin}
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
        {!isTile && explains && attribution.open && (
          <AttributionSection
            id={attributionPanelId}
            attribution={attribution.data}
            loading={attribution.loading}
            error={attribution.error}
            onRetry={attribution.retry}
            onMeasure={(measure) => attribution.load((signal) => explain({ measure }, signal))}
          />
        )}
        {!isTile && (
          <CardFooter
            payload={payload}
            copyText={host.copyText}
            recordsElsewhere={hasDrilldown(payload) && !host.drilldown && readable}
            receipt={table.notice || host.feedback?.notice}
          />
        )}
      </article>
      {/* 更新中的 article 会延迟播报其内部的实时区域。 */}
      <span role="status" aria-label="重算进度" className="sr-only">
        {host.busy ? "正在重算…" : ""}
      </span>
    </>
  );
}
