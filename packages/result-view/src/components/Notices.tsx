import { useState } from "react";
import { Check, Download, ExternalLink, Link2, Maximize2 } from "lucide-react";
import { ActionButton } from "./ActionButton.tsx";
import { Badge } from "./Badge.tsx";
import { INLINE_ROWS } from "./TableContent.tsx";
import type { CardActions } from "./ViewActions.ts";
import type { ExportLink, NoticeViewModel } from "./ViewModels.ts";

function CopyLinkButton({
  url,
  copyText,
}: {
  url: string;
  copyText: (text: string) => Promise<void>;
}) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");

  const copy = async () => {
    try {
      await copyText(url);
      setState("copied");
      if (typeof window !== "undefined") {
        window.setTimeout(() => setState("idle"), 2000);
      }
    } catch {
      setState("manual");
    }
  };

  if (state === "manual") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <input
          readOnly
          value={url}
          aria-label="导出链接（手动复制）"
          className="max-w-72 rounded-md border border-trans-15 bg-surface-primary px-2 py-1 text-2xs"
          onFocus={(e) => e.currentTarget.select()}
          // biome-ignore lint/a11y/noAutofocus: The fallback field must receive focus so keyboard users can copy immediately.
          autoFocus
        />
        <span>请全选上方链接后按 ⌘C / Ctrl+C 复制</span>
      </div>
    );
  }
  return (
    <ActionButton onClick={() => void copy()}>
      {state === "copied" ? <Check /> : <Link2 />}
      {state === "copied" ? "已复制" : "复制链接"}
    </ActionButton>
  );
}

export function noticesVisible(
  view: NoticeViewModel,
  rowCount: number,
  allRows: boolean,
  canFullscreen: boolean,
): boolean {
  return (
    (!allRows && rowCount > INLINE_ROWS && canFullscreen) ||
    !!(view.truncated || view.column_periods || view.observations)
  );
}

export function Notices({
  view,
  exportLink,
  rowCount,
  actions,
  allRows,
}: {
  view: NoticeViewModel;
  exportLink?: ExportLink;
  rowCount: number;
  actions: CardActions;
  allRows: boolean;
}) {
  const hiddenRows = !allRows && rowCount > INLINE_ROWS;
  const downloadable = exportLink && (view.truncated || view.column_periods || view.observations);
  const [pendingAction, setPendingAction] = useState<"export" | "fullscreen" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const runAction = async (kind: "export" | "fullscreen", action: () => Promise<void>) => {
    setPendingAction(kind);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "当前环境无法完成此操作。");
    } finally {
      setPendingAction(null);
    }
  };

  const { requestFullscreen, exportAction, copyText } = actions;
  if (!noticesVisible(view, rowCount, allRows, Boolean(requestFullscreen))) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-secondary text-2xs">
      {hiddenRows && requestFullscreen && (
        <ActionButton
          disabled={pendingAction === "fullscreen"}
          onClick={() => void runAction("fullscreen", requestFullscreen)}
        >
          <Maximize2 />
          全屏查看全部
        </ActionButton>
      )}
      {view.truncated && (
        <>
          <Badge>{`结果超出上限，已展示前 ${view.rows.length} 行`}</Badge>
          {!exportLink && <span>可下载完整结果（让助手导出），或缩小查询范围</span>}
        </>
      )}
      {downloadable && exportLink && (exportAction || copyText) && (
        <>
          {exportAction && (
            <ActionButton
              disabled={pendingAction === "export"}
              onClick={() => void runAction("export", () => exportAction.run(exportLink))}
            >
              {exportAction.kind === "download_file" ? <Download /> : <ExternalLink />}
              {exportAction.kind === "download_file" ? "下载 CSV" : "打开下载链接"}
            </ActionButton>
          )}
          {copyText && <CopyLinkButton url={exportLink.url} copyText={copyText} />}
        </>
      )}
      {exportLink && view.truncated && !exportAction && !copyText && (
        <span>可让助手提供完整结果下载链接，或缩小查询范围</span>
      )}
      {actionError && (
        <span role="alert" className="text-negative">
          {actionError}
        </span>
      )}
    </div>
  );
}
