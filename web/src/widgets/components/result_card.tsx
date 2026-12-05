import {
  ActionButton,
  compileView,
  type DrilldownTarget,
  type ViewActions,
  ViewRenderer,
} from "@pa/result-view";
import { ArrowUpRight, Download, Maximize2, Minimize2 } from "lucide-react";
import { type CSSProperties, useMemo, useState } from "react";
import { extractErrorMessage, type ResultCardPayload } from "../result_delivery.ts";

export type ResultCardProps = {
  run: ResultCardPayload | null;
  status: string;
  error: string | null;
  waiting: boolean;
  fullscreen: boolean;
  canFullscreen: boolean;
  safeAreaStyle?: CSSProperties;
  canExport: boolean;
  exploreHref?: string;
  onExport?: () => Promise<void>;
  onOpenExplore?: () => Promise<void>;
  onFullscreen?: () => Promise<void>;
  onExitFullscreen?: () => Promise<void>;
  onDrilldown?: (target: DrilldownTarget) => void;
};

// 对应 MCP 资源声明了 prefersBorder: false，卡片外框由本组件自行绘制
export function ResultCard({
  run,
  status,
  error,
  waiting,
  fullscreen,
  canFullscreen,
  safeAreaStyle,
  canExport,
  exploreHref,
  onExport,
  onOpenExplore,
  onFullscreen,
  onExitFullscreen,
  onDrilldown,
}: ResultCardProps) {
  const frame = fullscreen ? "mx-auto w-full max-w-5xl" : "";
  const [pendingAction, setPendingAction] = useState<"export" | "explore" | "fullscreen" | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const isKpi = useMemo(() => {
    if (!run) return false;
    const compiled = compileView(run.result, run.presentation, { title: run.structure_title });
    return !compiled.isEmpty && compiled.block.type === "kpi";
  }, [run]);

  const runAction = async (kind: "export" | "explore" | "fullscreen", fn: () => Promise<void>) => {
    setPendingAction(kind);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(extractErrorMessage(err, "当前环境无法完成此操作。"));
    } finally {
      setPendingAction(null);
    }
  };

  if (!run) {
    return (
      <div className={frame} style={safeAreaStyle}>
        <div className="overflow-hidden rounded-md border border-pa-line bg-pa-bg">
          {waiting ? (
            <ViewRenderer scene="card" state="loading" loadingLabel={status || "等待查询结果…"} />
          ) : error ? (
            <ViewRenderer scene="card" state="error" error={error} />
          ) : (
            <ViewRenderer scene="card" state="empty" emptyMessage={status || "暂无查询结果。"} />
          )}
        </div>
      </div>
    );
  }

  const exportCsvAction = canExport && onExport ? onExport : undefined;
  const openInExploreAction = exploreHref
    ? onOpenExplore
      ? { href: exploreHref, run: onOpenExplore }
      : { href: exploreHref }
    : undefined;
  const enterFullscreenAction =
    canFullscreen && !fullscreen && onFullscreen ? onFullscreen : undefined;
  const exitFullscreenAction = fullscreen && onExitFullscreen ? onExitFullscreen : undefined;

  const actions: ViewActions = {
    ...(exportCsvAction ? { exportCsv: exportCsvAction } : {}),
    ...(openInExploreAction ? { openInExplore: openInExploreAction } : {}),
    ...(enterFullscreenAction ? { requestFullscreen: enterFullscreenAction } : {}),
  };

  // ViewRenderer 在 KPI 模式下不渲染底部操作栏，导出与控制台入口由卡片页脚承载
  const kpiExportCsv = isKpi ? exportCsvAction : undefined;
  const kpiOpenInExplore = isKpi ? openInExploreAction : undefined;
  const kpiExploreRun = kpiOpenInExplore?.run;
  const showFooterBar = Boolean(
    enterFullscreenAction || exitFullscreenAction || kpiExportCsv || kpiOpenInExplore,
  );

  return (
    <div className={frame} style={safeAreaStyle}>
      <div className="overflow-hidden rounded-md border border-pa-line bg-pa-bg">
        {run.presentation_fallback?.reason ? (
          <div
            role="status"
            data-slot="presentation-fallback"
            className="border-pa-line-subtle border-b bg-pa-surface px-4 py-2 text-pa-muted text-xs"
          >
            {run.presentation_fallback.reason}
          </div>
        ) : null}

        <ViewRenderer
          scene="card"
          result={run.result}
          presentation={run.presentation}
          title={run.structure_title}
          actions={actions}
          onDrilldown={onDrilldown}
        />

        {showFooterBar ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-pa-line border-t bg-pa-bg px-4 py-2">
            <div className="flex flex-wrap items-center gap-2">
              {kpiExportCsv ? (
                <ActionButton
                  disabled={pendingAction === "export"}
                  onClick={() => void runAction("export", kpiExportCsv)}
                >
                  <Download />
                  导出 CSV
                </ActionButton>
              ) : null}
              {kpiExploreRun ? (
                <ActionButton
                  disabled={pendingAction === "explore"}
                  onClick={() => void runAction("explore", kpiExploreRun)}
                >
                  <ArrowUpRight />
                  在控制台打开
                </ActionButton>
              ) : kpiOpenInExplore ? (
                <a
                  href={kpiOpenInExplore.href}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-pa-line-strong bg-pa-bg px-2.5 py-1 font-medium text-pa-fg text-xs hover:bg-pa-surface pa-focus [&_svg]:size-3.5"
                >
                  <ArrowUpRight />
                  在控制台打开
                </a>
              ) : null}
              {actionError ? (
                <span role="alert" className="text-pa-danger-fg text-xs">
                  {actionError}
                </span>
              ) : null}
            </div>
            <div className="ms-auto flex items-center gap-2">
              {exitFullscreenAction ? (
                <ActionButton
                  disabled={pendingAction === "fullscreen"}
                  onClick={() => void runAction("fullscreen", exitFullscreenAction)}
                >
                  <Minimize2 />
                  退出全屏
                </ActionButton>
              ) : enterFullscreenAction ? (
                <ActionButton
                  disabled={pendingAction === "fullscreen"}
                  onClick={() => void runAction("fullscreen", enterFullscreenAction)}
                >
                  <Maximize2 />
                  全屏
                </ActionButton>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
