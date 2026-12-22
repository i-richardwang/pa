import type { CrystalBoxPayload, TrustBadge } from "@pa/kernel/protocol";
import {
  BookmarkPlus,
  Download,
  Info,
  LayoutDashboard,
  LockKeyhole,
  Maximize2,
  Minimize2,
  ShieldCheck,
  Split,
  X,
} from "lucide-react";
import type { CardHost } from "../card_host.ts";
import { ActionButton, type Disclosure } from "./ActionButton.tsx";
import { CaliberDrawer } from "./CaliberDrawer.tsx";
import { CardPopup } from "./CardPopup.tsx";
import { IconButton } from "./IconButton.tsx";
import { LoadingMark } from "./LoadingMark.tsx";
import { TRUST } from "./trust.ts";

export function CardTitle({
  title,
  badge,
  version,
}: {
  title: string;
  badge: TrustBadge;
  version?: string;
}) {
  const trust = TRUST[badge];
  return (
    <div className="flex min-w-0 items-center gap-2">
      <h2 className="truncate font-medium text-base text-primary">{title}</h2>
      <span
        data-trust={badge}
        className={`inline-flex shrink-0 items-center gap-1.5 font-book text-2xs ${trust.tone}`}
      >
        <span aria-hidden="true" className={`size-2 rounded-full ${trust.dot}`} />
        {trust.label}
        {version && <span className="text-secondary tabular-nums">v{version}</span>}
      </span>
    </div>
  );
}

export function CardHeader({
  payload,
  host,
  fullscreen,
  onToggleFullscreen,
  attribution,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  fullscreen: boolean;
  onToggleFullscreen?: () => void;
  /** The attribution panel of a card that can be explained. */
  attribution?: Disclosure & { toggle: () => void };
}) {
  const { trust_badge, view_spec } = payload;
  return (
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 flex-1 basis-44">
        <CardTitle
          title={payload.title}
          badge={trust_badge}
          version={
            trust_badge === "certified" && view_spec.metrics.length === 1
              ? view_spec.metrics[0]?.version
              : undefined
          }
        />
        {payload.description && (
          <p className="mt-0.5 line-clamp-2 text-secondary text-xs">{payload.description}</p>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        {host.busy && (
          <span role="status" className="inline-flex items-center gap-1 text-secondary text-2xs">
            <LoadingMark size="small" decorative className="w-auto" />
            正在重算…
          </span>
        )}
        {attribution && (
          <ActionButton
            onClick={attribution.toggle}
            disabled={host.busy}
            disclosure={{ open: attribution.open, panelId: attribution.panelId }}
          >
            <Split />
            {attribution.open ? "收起归因" : "归因拆解"}
          </ActionButton>
        )}
        {host.exportCsv && (
          <ActionButton onClick={host.exportCsv} disabled={host.busy}>
            <Download />
            导出 CSV
          </ActionButton>
        )}
        {host.pinToBoard && (
          <ActionButton onClick={host.pinToBoard} disabled={host.busy}>
            <LayoutDashboard />
            添加到看板
          </ActionButton>
        )}
        {host.saveView && (
          <ActionButton onClick={host.saveView} disabled={host.busy}>
            <BookmarkPlus />
            存为视图
          </ActionButton>
        )}
        {host.crystallize && (
          <ActionButton onClick={host.crystallize} disabled={host.busy}>
            <ShieldCheck />
            沉淀为官方指标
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

/** Marks of governance that changed what is shown; nothing when the result is whole. */
export function GovernanceNotes({ payload }: { payload: CrystalBoxPayload }) {
  const suppressed = payload.meta.suppressed_cell_count;
  const censored = payload.meta.censored_counts.reduce((n, c) => n + (c.count ?? 0), 0);
  const censorHidden = payload.meta.censored_counts.some((c) => c.suppressed);
  if (suppressed === 0 && censored === 0 && !censorHidden) return null;
  const note = "inline-flex items-center gap-1";
  return (
    <p className="m-0 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-secondary">
      {suppressed > 0 && (
        <span className={note} data-governance="suppressed">
          <LockKeyhole className="size-3" />
          已按最小样本量隐藏 {suppressed} 个单元格
        </span>
      )}
      {censored > 0 && (
        <span className={note} data-governance="censored">
          已排除 {censored} 条未满观察窗样本
        </span>
      )}
      {censorHidden && (
        <span className={note} data-governance="censored">
          少于最小样本量的未满观察窗样本数已隐藏
        </span>
      )}
    </p>
  );
}

export function ActionFeedback({ feedback }: { feedback: CardHost["feedback"] }) {
  if (feedback?.error)
    return (
      <div
        role="alert"
        className="flex shrink-0 items-start justify-between gap-2 rounded-lg bg-negative-surface px-3 py-2 text-negative text-xs"
      >
        <p className="min-w-0">{feedback.error}</p>
        {feedback.dismiss && (
          <button
            type="button"
            aria-label="关闭提示"
            onClick={feedback.dismiss}
            className="shrink-0 cursor-pointer rounded-xs pa-focus [&_svg]:size-3.5"
          >
            <X />
          </button>
        )}
      </div>
    );
  if (feedback?.notice)
    return (
      <p role="status" className="shrink-0 text-secondary text-xs">
        {feedback.notice}
      </p>
    );
  return null;
}

export function TileCaliber({ payload }: { payload: CrystalBoxPayload }) {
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
