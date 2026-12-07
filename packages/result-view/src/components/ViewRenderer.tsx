import type { Presentation, QueryResult } from "@pa/semantic";
import { ArrowUpRight, CircleAlertIcon, Download, Info } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { sceneInsetClass } from "../chart_config.ts";
import {
  compileView,
  resolveDrilldownTarget,
  type CompiledView,
  type DrilldownTarget,
} from "../compiler/index.ts";
import { VIEW_SCENES, type ViewScene } from "../scene.ts";
import { ActionButton } from "./ActionButton.tsx";
import { DataTable } from "./DataTable.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import { HeatMatrix } from "./HeatMatrix.tsx";
import { Kpis } from "./Kpis.tsx";
import { LoadingMark } from "./LoadingMark.tsx";
import { Notices, noticesVisible } from "./Notices.tsx";
import { QueryNotesDetails } from "./QueryNotes.tsx";
import { ScopeBadge } from "./ScopeBadge.tsx";
import type { ViewActions } from "./ViewActions.ts";
import type { ExportLink } from "./ViewModels.ts";

export type ViewState = "loading" | "error" | "empty" | "ready";

export type ViewRendererProps = {
  scene: ViewScene;
  state?: ViewState;
  error?: string | Error | null;
  emptyMessage?: string;
  loadingLabel?: string;
  exportLink?: ExportLink;
  allRows?: boolean;
  actions?: ViewActions;
  fallbackActions?: ReactNode;
  fallbackReason?: string;
  onDrilldown?: (target: DrilldownTarget) => void;
  className?: string;
} & (
  | {
      compiled: CompiledView;
      result?: never;
      presentation?: never;
      title?: never;
      truncated?: never;
    }
  | {
      compiled?: never;
      result?: QueryResult | null;
      presentation?: Presentation;
      title?: string;
      truncated?: string | boolean;
    }
);

const DEFAULT_PRESENTATION: Presentation = { type: "table" };
const DEFAULT_EMPTY_MESSAGE = "没有找到符合这些条件的数据。";
const FALLBACK_TITLE = "查询结果";
const NO_ACTIONS: ViewActions = {};

function ViewActionButtons({ actions }: { actions: ViewActions }) {
  const [pendingAction, setPendingAction] = useState<"export" | "explore" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const runAsync = async (kind: "export" | "explore", fn: () => Promise<void> | void) => {
    setPendingAction(kind);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "当前环境无法完成此操作。");
    } finally {
      setPendingAction(null);
    }
  };

  const { exportCsv, inspectDetails, openInExplore: explore } = actions;
  const runExplore = explore?.run;
  const hasAny = Boolean(exportCsv || inspectDetails || explore);
  if (!hasAny) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {exportCsv && (
        <ActionButton
          disabled={pendingAction === "export"}
          onClick={() => void runAsync("export", exportCsv)}
        >
          <Download />
          导出 CSV
        </ActionButton>
      )}
      {inspectDetails && (
        <ActionButton onClick={inspectDetails}>
          <Info />
          查看口径
        </ActionButton>
      )}
      {explore &&
        (runExplore ? (
          <ActionButton
            disabled={pendingAction === "explore"}
            onClick={() => void runAsync("explore", runExplore)}
          >
            <ArrowUpRight />
            在控制台打开
          </ActionButton>
        ) : explore.href ? (
          <a
            href={explore.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-trans-15 bg-surface-primary px-2.5 py-1 font-book text-primary text-2xs hover:bg-trans-5 pa-focus [&_svg]:size-3.5"
          >
            <ArrowUpRight />
            在控制台打开
          </a>
        ) : null)}
      {actionError && (
        <span role="alert" className="text-negative text-2xs">
          {actionError}
        </span>
      )}
    </div>
  );
}

function NoticeBanner({
  compiled,
  scene,
  fallbackActions,
  fallbackReason,
}: {
  compiled: CompiledView;
  scene: ViewScene;
  fallbackActions?: ReactNode;
  fallbackReason?: string;
}) {
  const fallbackMessage = compiled.fallbackReason ?? fallbackReason;
  const noteItems =
    scene === "tile"
      ? []
      : compiled.notices.filter(
          (notice) => notice.kind === "observation" || notice.kind === "user_note",
        );

  if (!fallbackMessage && !noteItems.length) return null;

  const bandPad = scene === "card" ? "px-4 pt-2" : scene === "tile" ? "pb-1.5" : "pb-2";

  return (
    <div data-slot="view-notices" className={`flex shrink-0 flex-col gap-1.5 ${bandPad}`}>
      {fallbackMessage ? (
        <div
          role="status"
          data-slot="view-fallback"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-trans-10 bg-trans-5 px-3 py-2 text-gray-stronger text-2xs"
        >
          <span className="flex min-w-0 items-center gap-2">
            <CircleAlertIcon aria-hidden="true" className="size-3.5 shrink-0 text-yellow-strong" />
            <span className="min-w-0">{fallbackMessage}</span>
          </span>
          {fallbackActions ? (
            <div className="flex shrink-0 items-center gap-1.5">{fallbackActions}</div>
          ) : null}
        </div>
      ) : null}

      {noteItems.length === 1 ? (
        <p className="text-secondary text-2xs">{noteItems[0].message}</p>
      ) : noteItems.length > 1 ? (
        <ul className="space-y-0.5 text-secondary text-2xs">
          {noteItems.map((item) => (
            <li key={`${item.kind}:${item.column ?? ""}:${item.message}`}>{item.message}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function PageFooterBand({
  leading,
  children,
}: {
  leading?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-trans-10 border-t px-3 py-3">
      {leading && <div className="flex min-w-0 grow items-center gap-2">{leading}</div>}
      {children}
    </div>
  );
}

export function ViewPageFooter({
  compiled,
  actions = NO_ACTIONS,
  exportLink,
  leading,
}: {
  compiled: CompiledView;
  actions?: ViewActions;
  exportLink?: ExportLink;
  leading?: ReactNode;
}) {
  const count =
    compiled.result.rows.length > 0 && compiled.block.type !== "kpi"
      ? `共 ${compiled.block.table.rows.length} 行`
      : null;

  return (
    <PageFooterBand leading={leading ?? <ScopeBadge compiled={compiled} />}>
      <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-secondary text-2xs">
        {count && <span className="font-book">{count}</span>}
        {compiled.block.type !== "kpi" && (
          <Notices
            view={compiled.noticeModel}
            exportLink={exportLink}
            rowCount={compiled.block.table.rows.length}
            actions={actions}
            allRows
          />
        )}
        <ViewActionButtons actions={actions} />
      </div>
    </PageFooterBand>
  );
}

export function ViewRenderer({
  scene,
  state,
  result: rawResult,
  presentation,
  compiled: precompiled,
  title,
  error,
  emptyMessage = DEFAULT_EMPTY_MESSAGE,
  loadingLabel = "正在加载",
  exportLink,
  truncated,
  allRows = VIEW_SCENES[scene].allRows,
  actions,
  fallbackActions,
  fallbackReason,
  onDrilldown,
  className,
}: ViewRendererProps) {
  const traits = VIEW_SCENES[scene];
  const inset = sceneInsetClass(scene);
  const activePresentation = presentation ?? DEFAULT_PRESENTATION;
  const activeActions = actions ?? NO_ACTIONS;

  const compiled = useMemo(
    () =>
      precompiled ??
      (rawResult ? compileView(rawResult, activePresentation, { title, truncated }) : null),
    [precompiled, rawResult, activePresentation, title, truncated],
  );

  const result = compiled?.result;
  const errorMessage =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : (compiled?.error ?? null);

  const resolvedState: ViewState =
    state === "loading"
      ? "loading"
      : state === "error" || errorMessage !== null
        ? "error"
        : state === "empty" || !result || !compiled || compiled.isEmpty
          ? "empty"
          : "ready";

  const heading = compiled?.title ?? (title?.trim() || FALLBACK_TITLE);
  const subtitle = compiled?.subtitle;
  const headerMeta = [subtitle, result ? `数据截至 ${result.metadata.as_of_month}` : null]
    .filter(Boolean)
    .join(" · ");

  const renderBody = () => {
    if (resolvedState === "loading") {
      return (
        <div
          className={`flex flex-col items-center justify-center ${
            traits.fill ? "min-h-0 flex-1" : "min-h-[140px]"
          } ${inset} ${traits.emptyPad}`}
        >
          <LoadingMark size={scene === "tile" ? "small" : "default"} label={loadingLabel} />
        </div>
      );
    }

    if (resolvedState === "error") {
      return (
        <div
          role="alert"
          className={`flex flex-col ${
            traits.fill ? "min-h-0 flex-1 justify-center" : ""
          } ${inset} ${traits.emptyPad}`}
        >
          <div className="flex items-start gap-2 rounded-lg border border-trans-10 bg-trans-2 px-3 py-2.5 text-xs">
            <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-negative" />
            <p className="min-w-0 text-gray-stronger">{errorMessage ?? "暂时无法加载此视图。"}</p>
          </div>
        </div>
      );
    }

    if (resolvedState === "empty" || !result || !compiled) {
      return (
        <div
          className={`flex flex-col ${
            traits.fill ? "min-h-0 flex-1 justify-center" : ""
          } ${inset} ${traits.emptyPad}`}
        >
          <p className="text-secondary text-xs">{emptyMessage}</p>
        </div>
      );
    }

    const block = compiled.block;
    if (block.type === "kpi") {
      return (
        <div className={`flex flex-col ${traits.fill ? "min-h-0 flex-1" : ""}`}>
          <Kpis
            totals={block.totals}
            scene={scene}
            canOpen={
              onDrilldown
                ? (column) =>
                    result.columns.find((col) => col.key === column)?.drilldown_available === true
                : undefined
            }
            onOpen={
              onDrilldown
                ? (column) => {
                    const metric = block.totals.metrics.find((item) => item.column === column);
                    const singleRow =
                      result.rows.length === 1 && result.metadata.buckets.length <= 1;
                    const target = resolveDrilldownTarget(result, singleRow ? 0 : -1, column, {
                      ...(metric?.period ? { period: metric.period } : {}),
                      summary: !singleRow,
                    });
                    if (target) onDrilldown(target);
                  }
                : undefined
            }
          />
        </div>
      );
    }

    const rowCount = block.table.rows.length;
    const showNotices = noticesVisible(
      compiled.noticeModel,
      rowCount,
      allRows,
      Boolean(activeActions.requestFullscreen),
    );
    const hasExtraActions = Boolean(
      activeActions.exportCsv || activeActions.inspectDetails || activeActions.openInExplore,
    );
    const inlineChromeBar =
      traits.inlineChrome && (showNotices || hasExtraActions) ? (
        <div
          className={`flex shrink-0 flex-wrap items-center gap-2 border-trans-10 border-t ${inset} py-2`}
        >
          {showNotices && (
            <Notices
              view={compiled.noticeModel}
              exportLink={exportLink}
              rowCount={rowCount}
              actions={activeActions}
              allRows={allRows}
            />
          )}
          <ViewActionButtons actions={activeActions} />
        </div>
      ) : null;

    const cellDrilldown =
      "chart" in block || !onDrilldown
        ? {}
        : {
            canOpenCell: (row: number, columnIndex: number) => {
              const col = block.table.columns[columnIndex];
              if (col?.kind !== "value" || col.drillable === false) return false;
              return resolveDrilldownTarget(result, row, col.formatKey) !== null;
            },
            onOpenCell: (row: number, columnIndex: number) => {
              const col = block.table.columns[columnIndex];
              if (col?.kind !== "value" || col.drillable === false) return;
              const target = resolveDrilldownTarget(result, row, col.formatKey);
              if (target) onDrilldown(target);
            },
          };

    return (
      <div className={`flex flex-col ${traits.fill ? "min-h-0 flex-1" : ""}`}>
        {"chart" in block ? (
          <div className={traits.fill ? "flex min-h-0 flex-1 flex-col" : ""}>
            <ViewChartCanvas
              chart={block.chart}
              scene={scene}
              canOpenPoint={
                onDrilldown
                  ? ({ row, column }) => resolveDrilldownTarget(result, row, column) !== null
                  : undefined
              }
              onPointClick={
                onDrilldown
                  ? ({ row, column }) => {
                      const target = resolveDrilldownTarget(result, row, column);
                      if (target) onDrilldown(target);
                    }
                  : undefined
              }
            />
          </div>
        ) : block.table.layout === "matrix" && block.table.shading ? (
          <HeatMatrix
            model={block.table}
            shading={block.table.shading}
            scene={scene}
            allRows={allRows}
            {...cellDrilldown}
          />
        ) : (
          <DataTable model={block.table} scene={scene} allRows={allRows} {...cellDrilldown} />
        )}
        {inlineChromeBar}
      </div>
    );
  };

  return (
    <section
      data-slot="view-renderer"
      data-scene={scene}
      data-state={resolvedState}
      className={`flex min-w-0 flex-col text-primary tabular-nums ${
        traits.fill ? "h-full min-h-0 flex-1" : "w-full"
      }${className ? ` ${className}` : ""}`}
    >
      {traits.title && (compiled || title) ? (
        <div className="shrink-0 px-4 pt-3 pb-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate font-book text-base text-primary">{heading}</h2>
          </div>
          {headerMeta && <p className="mt-0.5 text-secondary text-2xs">{headerMeta}</p>}
        </div>
      ) : null}

      {compiled &&
      (resolvedState === "ready" || (resolvedState === "empty" && compiled.isEmpty)) ? (
        <NoticeBanner
          compiled={compiled}
          fallbackActions={fallbackActions}
          fallbackReason={fallbackReason}
          scene={scene}
        />
      ) : null}

      {renderBody()}

      {traits.scopeBand && result && compiled && resolvedState !== "loading" ? (
        <div className="flex shrink-0 flex-col items-start gap-2 border-trans-10 border-t bg-trans-5 px-4 py-3">
          <div className="flex w-full flex-wrap items-center gap-2">
            <ScopeBadge compiled={compiled} />
            {result.metadata.observation_scopes.length > 0 && (
              <div className="flex items-start gap-1.5 text-secondary text-2xs">
                <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
                <span>{result.metadata.observation_scopes.join(" · ")}</span>
              </div>
            )}
          </div>
          {compiled.queryNotes.length > 0 && (
            <QueryNotesDetails
              view={{
                id: result.metadata.snapshot_fingerprint,
                view_title: compiled.title,
                display_notes: compiled.queryNotes,
              }}
            />
          )}
        </div>
      ) : null}
    </section>
  );
}
