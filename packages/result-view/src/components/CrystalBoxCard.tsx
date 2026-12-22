import type { BaselineComparison, CrystalBoxPayload } from "@pa/kernel/protocol";
import { useEffect, useId, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { decideStage, resultShape } from "../compiler/chart_decision.ts";
import { useEscapeLayer } from "../theme/dismiss.ts";
import { useModalSurface } from "../theme/modal_surface.ts";
import { CaliberDrawer } from "./CaliberDrawer.tsx";
import { CardControls, showsControls } from "./CardControls.tsx";
import { ActionFeedback, CardHeader, GovernanceNotes } from "./CardHeader.tsx";
import { ChartStage, useStage } from "./ChartStage.tsx";
import { BaselinePanel, ComparisonPanel, DiffBanner } from "./ComparisonView.tsx";

interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  /** What the surface showing the card lends it; a bare card is read-only. */
  host?: CardHost;
  /** `tile`: the card fills a frame that already carries its title and actions. */
  variant?: "default" | "tile";
  /** Whether the query controls are shown; a tile hides them until asked. */
  controls?: boolean;
  /** Controlled full screen, for a frame that offers its own way in. */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

const BARE_HOST: CardHost = {};

type Baseline = { runId: string; open: boolean; data?: BaselineComparison; error?: string };

/** The certified baseline of a derived card: fetched on first opening, then kept for the run. */
function useBaseline(payload: CrystalBoxPayload, fetch: CardHost["compareBaseline"]) {
  const [state, setState] = useState<Baseline | null>(null);
  const request = useRef<AbortController | null>(null);
  const runId = payload.run_id;
  if (state && state.runId !== runId) setState(null);
  const current = state?.runId === runId ? state : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 在途请求只属于发起它的那次运行，换了运行即中止
  useEffect(() => () => request.current?.abort(), [runId]);
  const shown = current?.open ?? false;
  const available =
    fetch && payload.trust_badge === "derived" && payload.comparison?.kind !== "baseline";
  function toggle() {
    request.current?.abort();
    if (shown || current?.data) {
      setState({ runId, data: current?.data, open: !shown });
      return;
    }
    if (!fetch) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ runId, open: true });
    fetch(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ runId, open: true, data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            runId,
            open: true,
            error: error instanceof Error && error.message ? error.message : "无法运行官方基线。",
          });
      },
    );
  }
  return { available, shown, current, toggle };
}

/**
 * A result card: an editor from one view to the next. It draws the payload, and every control it
 * offers turns into a `ViewEditPatch` handed to `host.edit`.
 */
export function CrystalBoxCard({
  payload,
  host = BARE_HOST,
  variant = "default",
  controls,
  expanded,
  onExpandedChange,
}: CrystalBoxCardProps) {
  const root = useRef<HTMLElement>(null);
  const baselinePanelId = useId();
  const stage = useStage(payload);
  const [selfExpanded, setSelfExpanded] = useState(false);
  const hosted = host.fullscreen;
  // 全屏只切换同一节点的布局，卡片内的视图、度量、排序、搜索与读数都留在原处。
  const overlay = !hosted && (expanded ?? selfExpanded);
  const fullscreen = hosted?.active ?? overlay;
  const setOverlay = onExpandedChange ?? setSelfExpanded;
  const toggleFullscreen = hosted ? hosted.toggle : () => setOverlay(!overlay);
  const isTile = variant === "tile" && !fullscreen;
  const fill = isTile || fullscreen;
  const baseline = useBaseline(payload, host.compareBaseline);

  useModalSurface(overlay, root);
  useEscapeLayer("fullscreen", overlay, root, () => setOverlay(false));

  // A tile's KPI already carries its difference, so the panel below would only repeat it.
  const inlineDelta =
    isTile && payload.comparison?.comparable && stage.presentation.shown === "kpi";
  const layout = overlay
    ? "fixed inset-0 z-40 flex flex-col gap-3 overflow-auto overscroll-contain bg-surface-primary p-4 outline-none sm:p-6"
    : isTile
      ? "flex h-full min-h-0 flex-col gap-2"
      : `flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 ${fullscreen ? "h-full min-h-0 overflow-auto" : ""}`;
  return (
    <article
      ref={root}
      aria-busy={!!host.busy}
      data-trust={isTile ? payload.trust_badge : undefined}
      data-stage-kind={decideStage(resultShape(payload))}
      className={`${layout} text-primary`}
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
          host={host}
          fullscreen={fullscreen}
          onToggleFullscreen={toggleFullscreen}
        />
      )}
      <ActionFeedback feedback={host.feedback} />
      {(payload.diff?.changed || baseline.available) && (
        <DiffBanner
          diff={payload.diff}
          baselineOpen={baseline.shown}
          baselinePanelId={baselinePanelId}
          busy={host.busy}
          onCompareBaseline={baseline.available ? baseline.toggle : undefined}
        />
      )}
      {(controls ?? !isTile) && showsControls(payload, host) && (
        <CardControls payload={payload} host={host} />
      )}
      <ChartStage payload={payload} host={host} compact={isTile} fill={fill} stage={stage} />
      <GovernanceNotes payload={payload} />
      {payload.comparison && !inlineDelta && (
        <ComparisonPanel payload={payload} comparison={payload.comparison} />
      )}
      {baseline.shown && (
        <BaselinePanel
          id={baselinePanelId}
          payload={payload}
          baseline={baseline.current?.data}
          loading={!baseline.current?.data && !baseline.current?.error}
          error={baseline.current?.error}
        />
      )}
      {!isTile && <CaliberDrawer payload={payload} />}
    </article>
  );
}
