import { chartTitles, LoadingMark } from "@pa/result-view";
import type { ReportDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { HistoryIcon, RotateCcwIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { getErrorMessage, isConflictError } from "#/lib/errors";
import { reportVersionsQueryOptions, useRestoreReportVersionMutation } from "#/queries";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyPanel,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  toastManager,
} from "#/ui/index";

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return DATE_TIME_FORMATTER.format(date);
}

export type ReportVersionsSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reportId: string;
  currentRevision: number;
  onRestored: (report: ReportDto) => void;
};

export function ReportVersionsSheet({
  open,
  onOpenChange,
  reportId,
  currentRevision,
  onRestored,
}: ReportVersionsSheetProps): React.ReactElement {
  const [actionError, setActionError] = useState<string | null>(null);
  const [restoringRevision, setRestoringRevision] = useState<number | null>(null);

  const versionsQuery = useQuery({
    ...reportVersionsQueryOptions(reportId),
    enabled: open,
  });
  const restoreVersion = useRestoreReportVersionMutation();

  const handleOpenChange = (next: boolean) => {
    if (!next) setActionError(null);
    onOpenChange(next);
  };

  const handleRestore = async (targetRevision: number) => {
    setActionError(null);
    setRestoringRevision(targetRevision);
    try {
      const updated = await restoreVersion.mutateAsync({
        id: reportId,
        revision: targetRevision,
        if_revision: currentRevision,
      });
      toastManager.add({
        type: "success",
        title: `已恢复至版本 v${targetRevision}`,
      });
      onRestored(updated);
      handleOpenChange(false);
    } catch (reason: unknown) {
      if (isConflictError(reason)) {
        setActionError("此报告已被他人更新，请先关闭窗口并重新载入最新版本后再尝试恢复。");
      } else {
        setActionError(getErrorMessage(reason, "恢复版本失败"));
      }
    } finally {
      setRestoringRevision(null);
    }
  };

  const versions = versionsQuery.data ?? [];

  return (
    <Sheet onOpenChange={handleOpenChange} open={open}>
      <SheetPopup className="max-w-lg" side="right">
        <SheetHeader>
          <SheetTitle>版本历史</SheetTitle>
          <SheetDescription>查看最近保存的历史版本，可一键恢复到指定版本。</SheetDescription>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-3">
          {actionError || versionsQuery.error ? (
            <Alert variant="error">
              <AlertDescription>
                {actionError ?? getErrorMessage(versionsQuery.error, "加载版本历史失败")}
              </AlertDescription>
            </Alert>
          ) : null}

          {versionsQuery.isPending ? (
            <div className="py-12">
              <LoadingMark label="正在加载版本历史" size="small" />
            </div>
          ) : versions.length === 0 ? (
            <EmptyPanel icon={<HistoryIcon />} text="暂无历史版本" />
          ) : (
            <div className="flex flex-col gap-2">
              {versions.map((version) => {
                const isCurrent = version.revision === currentRevision;
                return (
                  <div
                    className="flex items-center justify-between gap-3 rounded-lg border border-pa-line p-3"
                    key={version.revision}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <Badge variant={isCurrent ? "success" : "default"}>
                          v{version.revision}
                        </Badge>
                        {isCurrent ? <Badge variant="default">当前版本</Badge> : null}
                        <Badge>{chartTitles[version.presentation.type]}</Badge>
                      </div>
                      <p className="mt-1.5 truncate font-medium text-pa-fg text-sm">
                        {version.name}
                      </p>
                      <p className="mt-0.5 text-pa-muted text-xs tabular-nums">
                        {formatTimestamp(version.created_at)}
                      </p>
                    </div>
                    <Button
                      disabled={isCurrent || restoreVersion.isPending}
                      loading={restoringRevision === version.revision}
                      onClick={() => void handleRestore(version.revision)}
                      size="compact"
                      variant="subtle"
                    >
                      <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                      恢复
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}
