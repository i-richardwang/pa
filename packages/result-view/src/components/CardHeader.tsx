import { TRUST } from "./trust.ts";
import type { ClockSpec, CrystalBoxPayload } from "@pa/kernel/protocol";
import { Download, Maximize2, Minimize2, Info, X } from "lucide-react";
import { cellLabel } from "../compiler/format.ts";
import { ActionButton } from "./ActionButton.tsx";
import { IconButton } from "./IconButton.tsx";
import { LoadingMark } from "./LoadingMark.tsx";

import { CardPopup, pill } from "./CardPopup.tsx";
import { CaliberDrawer } from "./CaliberDrawer.tsx";
import type { CrystalBoxCardProps } from "./CrystalBoxCard.tsx";

const GRAIN_LABEL = { week: "按周", month: "按月", quarter: "按季", year: "按年" } as const;
export function clockSummary(clock: ClockSpec, points: string[]): string {
  switch (clock.kind) {
    case "point":
      return `观察时点 ${clock.at}`;
    case "latest":
      return points[0] ? `最新观察时点 ${points[0]}` : "最新观察时点";
    case "series":
      return clock.points.length > 3
        ? `观察时点 ${clock.points[0]} … ${clock.points.at(-1)}（${clock.points.length} 个）`
        : `观察时点 ${clock.points.join("、")}`;
    case "range":
      return `${clock.from} 至 ${clock.to}（${GRAIN_LABEL[clock.grain]}）`;
  }
}

export function CardHeader({
  payload,
  clockControl,
  fullscreen,
  onToggleFullscreen,
  busy,
  onExportCsv,
}: Pick<
  CrystalBoxCardProps,
  "payload" | "clockControl" | "fullscreen" | "onToggleFullscreen" | "busy" | "onExportCsv"
>) {
  const trust = TRUST[payload.trust_badge];
  return (
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 flex-1 basis-44 space-y-1">
        <span
          data-trust={payload.trust_badge}
          className={`inline-flex items-center gap-1.5 font-book text-2xs ${trust.tone}`}
        >
          <span aria-hidden="true" className={`size-2 rounded-full ${trust.dot}`} />
          {trust.label}
          {payload.trust_badge === "certified" && payload.view_spec.metrics.length === 1 && (
            <span className="text-secondary tabular-nums">
              v{payload.view_spec.metrics[0]?.version}
            </span>
          )}
        </span>
        <h2 className="truncate font-medium text-base text-primary">{payload.title}</h2>
        {payload.description && <p className="text-secondary text-xs">{payload.description}</p>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        {busy && (
          <span role="status" className="inline-flex items-center gap-1 text-secondary text-2xs">
            <LoadingMark size="small" decorative className="w-auto" />
            正在重算…
          </span>
        )}
        {!clockControl && (
          <span className="text-secondary text-2xs tabular-nums">
            {clockSummary(payload.clock, payload.meta.clock_points)}
          </span>
        )}
        {onExportCsv && (
          <ActionButton onClick={onExportCsv} disabled={busy}>
            <Download />
            导出 CSV
          </ActionButton>
        )}
        {onToggleFullscreen && (
          <IconButton label={fullscreen ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>
            {fullscreen ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
      </div>
    </header>
  );
}

export function GovernanceStrip({
  payload,
  compact = false,
}: {
  payload: CrystalBoxPayload;
  compact?: boolean;
}) {
  const marks = Object.entries(payload.narrative.effective_dates).flatMap(([key, value]) => {
    const source = /^「(.+)」数据截至$/.exec(key)?.[1];
    return source ? [`${source} ${value}`] : [];
  });
  const watermarks = marks.length
    ? marks
    : Object.entries(payload.effective_watermarks).map(([k, v]) => `${k} ${v}`);
  const suppressed = payload.meta.suppressed_cell_count;
  const censored = payload.meta.censored_counts.reduce((n, c) => n + (c.count ?? 0), 0);
  const censorHidden = payload.meta.censored_counts.some((c) => c.suppressed);
  if (compact && suppressed === 0 && censored === 0 && !censorHidden) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {!compact && (
        <span className={pill} title={`数据版本 ${payload.publication_version}`}>
          数据水位：{cellLabel(watermarks.join("；"))}
        </span>
      )}
      {suppressed > 0 && (
        <span className={pill} data-governance="suppressed">
          已按最小样本量隐藏 {suppressed} 个单元格
        </span>
      )}
      {censored > 0 && (
        <span className={pill} data-governance="censored">
          已排除 {censored} 条未满观察窗样本
        </span>
      )}
      {censorHidden && (
        <span className={pill} data-governance="censored">
          少于最小样本量的未满观察窗样本数已隐藏
        </span>
      )}
    </div>
  );
}

export function ActionFeedback({
  error,
  notice,
  onDismiss,
}: {
  error?: string | null;
  notice?: string | null;
  onDismiss?: () => void;
}) {
  if (error)
    return (
      <div
        role="alert"
        className="flex items-start justify-between gap-2 rounded-lg bg-negative-surface px-3 py-2 text-negative text-xs"
      >
        <p className="min-w-0">{error}</p>
        {onDismiss && (
          <button
            type="button"
            aria-label="关闭提示"
            onClick={onDismiss}
            className="shrink-0 cursor-pointer rounded-xs pa-focus [&_svg]:size-3.5"
          >
            <X />
          </button>
        )}
      </div>
    );
  if (notice)
    return (
      <p role="status" className="text-secondary text-xs">
        {notice}
      </p>
    );
  return null;
}

export function TileCaliber({ payload }: Pick<CrystalBoxCardProps, "payload">) {
  return (
    <CardPopup
      title="口径说明"
      className="cursor-pointer rounded-md p-1 text-secondary hover:bg-trans-5 pa-focus"
      label="口径说明"
      wide
      trigger={<Info className="size-3.5" />}
    >
      <CaliberDrawer payload={payload} expanded />
    </CardPopup>
  );
}
