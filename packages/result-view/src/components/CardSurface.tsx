import {
  type CrystalBoxPayload,
  currentColumns,
  degenerateMeasures,
  hasExportableReadings,
} from "@pa/kernel/protocol";
import { useMemo, useRef, useState } from "react";
import type { ReadingCardHost } from "../card_host.ts";
import { useEscapeLayer } from "../theme/dismiss.ts";
import { useModalSurface } from "../theme/modal_surface.ts";
import { ResultNotes } from "./CardHeader.tsx";
import { useStage, type Stage } from "./ChartStage.tsx";
import { useTableView } from "./table_view.ts";

export function useCurrentPayload(source: CrystalBoxPayload) {
  return useMemo(() => {
    const columns = currentColumns(source);
    return columns === source.columns ? source : { ...source, columns };
  }, [source]);
}

export function useCardLayout(
  title: string,
  host: Pick<ReadingCardHost, "fullscreen" | "isolatePreview"> | undefined,
  embedded: boolean,
  expanded?: boolean,
  onExpandedChange?: (expanded: boolean) => void,
) {
  const root = useRef<HTMLElement>(null);
  const hosted = host?.fullscreen;
  const [selfExpanded, setSelfExpanded] = useState(false);
  const overlay = !hosted && (expanded ?? selfExpanded);
  const fullscreen = hosted?.active ?? overlay;
  const setOverlay = onExpandedChange ?? setSelfExpanded;
  const toggleFullscreen = hosted ? hosted.toggle : () => setOverlay(!overlay);
  useModalSurface(overlay, root, host?.isolatePreview);
  useEscapeLayer("fullscreen", overlay, root, () => setOverlay(false));
  const layout = overlay
    ? "fixed inset-0 z-40 flex flex-col gap-4 overflow-auto overscroll-contain bg-surface-primary p-4 outline-none sm:p-6"
    : embedded && !fullscreen
      ? "pa-result-tile flex h-full min-h-0 flex-col gap-1"
      : `flex flex-col gap-3 p-4 sm:p-5 pa-result-sheet ${fullscreen ? "h-full min-h-0 overflow-auto" : ""}`;
  return {
    fullscreen,
    toggleFullscreen,
    article: {
      ref: root,
      className: `group/card ${layout} text-primary`,
      ...(overlay && {
        role: "dialog",
        "aria-modal": true,
        "aria-label": `${title} · 全屏预览`,
        tabIndex: -1,
      }),
    },
  };
}

export function useCardStage(
  payload: CrystalBoxPayload,
  { copyText, exportCsv }: ReadingCardHost,
  roomy: boolean,
  hasRecords: boolean,
) {
  const stage = useStage(payload);
  const { shown, capabilities } = stage.presentation;
  const table = useTableView(payload, roomy && shown === "table");
  const exportable = useMemo(() => hasExportableReadings(table.projection), [table.projection]);
  // A table search filters the copied rows. CSV always exports the whole run.
  const filtered = table.search?.active;
  const copyLabel = filtered
    ? `复制${hasRecords ? "汇总表" : ""}匹配行${table.overall ? "与整体" : ""}`
    : hasRecords
      ? "复制汇总表"
      : "复制表格";
  const exportLabel = `导出${filtered ? "完整" : ""}${hasRecords ? "汇总" : ""} CSV`;
  return {
    stage,
    table,
    actions: {
      copyTable:
        exportable && copyText && shown === "table" && table.rows.length > 0
          ? { label: copyLabel, onSelect: () => void table.copy(copyText) }
          : undefined,
      exportCsv: exportable && exportCsv ? { label: exportLabel, onSelect: exportCsv } : undefined,
      display: capabilities.has_readable_figure ? stage : undefined,
    },
  };
}

export function MeasureWarnings({
  payload,
  canGroup,
}: {
  payload: CrystalBoxPayload;
  canGroup?: boolean;
}) {
  return degenerateMeasures(payload).map(({ measure, title, reason, operation, whole_measure }) => (
    <p key={measure + operation} className="text-xs text-secondary" data-degenerate>
      「{title}」{reason}。
      {whole_measure && operation === "/" && canGroup ? "选择分组可查看各组占比。" : null}
    </p>
  ));
}

export function StageNotes({ payload, stage }: { payload: CrystalBoxPayload; stage: Stage }) {
  const { shown, compiled, focus } = stage.presentation;
  return (
    <ResultNotes
      payload={payload}
      measure={focus}
      starred={shown === "chart" ? compiled?.chart.censored : undefined}
    />
  );
}
