import type { BaselineComparison, CrystalBoxPayload } from "@pa/kernel/protocol";
import { useEffect, useId, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { decideStage, resultShape, stageModes, type ViewMode } from "../compiler/chart_decision.ts";
import { CaliberDrawer } from "./CaliberDrawer.tsx";
import { CardControls, showsControls } from "./CardControls.tsx";
import { ActionFeedback, CardHeader, GovernanceNotes } from "./CardHeader.tsx";
import { ChartStage } from "./ChartStage.tsx";
import { BaselinePanel, ComparisonPanel, DiffBanner } from "./ComparisonView.tsx";

export interface CrystalBoxCardProps {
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

type Baseline = { runId: string; data?: BaselineComparison; error?: string };

/** The certified baseline of a derived card: fetched on first opening, then kept for the run. */
function useBaseline(payload: CrystalBoxPayload, fetch: CardHost["compareBaseline"]) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Baseline | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const runId = payload.run_id;
  const current = state?.runId === runId ? state : null;
  const shown = open && current !== null;
  const available =
    fetch && payload.trust_badge === "derived" && payload.comparison?.kind !== "baseline";
  function toggle() {
    request.current?.abort();
    if (shown) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (current?.data || !fetch) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ runId });
    fetch(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ runId, data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            runId,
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
  const [mode, setMode] = useState<ViewMode>();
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

  const exit = useRef(setOverlay);
  exit.current = setOverlay;
  useEffect(() => {
    if (!overlay) return;
    root.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const card = root.current;
      const focused =
        event.target instanceof Element
          ? event.target.closest('[role="dialog"], [role="alertdialog"]')
          : null;
      // 捕获阶段先于各浮层自己的 Escape 处理：卡片里还有读数固定着或浮层开着，或焦点落在别的对话框里，
      // 这一下就归它们。只看焦点而不数页面上的对话框，是因为通知条也自称对话框却从不接键盘。
      const layered =
        card?.querySelector('[data-readout="pinned"], [role="dialog"]') ||
        (focused && !focused.contains(card));
      if (!layered) exit.current(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [overlay]);

  const shape = resultShape(payload);
  const inlineDelta =
    isTile &&
    payload.comparison?.comparable &&
    (mode ?? stageModes(shape, payload.view_spec.presentation?.default_view).initial) === "kpi";
  const layout = overlay
    ? "fixed inset-0 z-40 flex flex-col gap-3 overflow-auto bg-surface-primary p-4 outline-none sm:p-6"
    : isTile
      ? "flex h-full min-h-0 flex-col gap-2"
      : `flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 ${fullscreen ? "min-h-full" : ""}`;
  return (
    <article
      ref={root}
      aria-busy={!!host.busy}
      data-trust={isTile ? payload.trust_badge : undefined}
      data-stage-kind={decideStage(shape)}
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
      <ChartStage
        payload={payload}
        host={host}
        compact={isTile}
        fill={fill}
        mode={mode}
        onModeChange={setMode}
      />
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
