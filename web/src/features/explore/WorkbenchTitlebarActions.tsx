import type { ReportDto } from "@pa/semantic";
import { Link } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  BookmarkPlusIcon,
  CopyPlusIcon,
  DownloadIcon,
  EyeIcon,
  HistoryIcon,
  PanelRightIcon,
  RotateCcwIcon,
  SaveIcon,
  StarIcon,
} from "lucide-react";
import type * as React from "react";
import {
  Button,
  CopyButton,
  HeaderIconButton,
  HeaderMenu,
  HeaderTextAction,
  MenuItem,
} from "#/ui/index";

export function WorkbenchTitlebarActions({
  dirty,
  fromBoard,
  isSaving,
  isRunning,
  canAuthor,
  canEdit,
  isAdmin,
  hasDiagnostics,
  hasDraftName,
  report,
  hasRun,
  isExporting,
  shareUrl,
  visibility,
  isOfficial,
  inspectorOpen,
  onDiscard,
  onOpenBoard,
  onOpenVersions,
  onExportCsv,
  onOpenSaveAs,
  onSave,
  onToggleVisibility,
  onToggleOfficial,
  onToggleArchive,
  onOpenInspector,
}: {
  dirty: boolean;
  fromBoard?: string;
  isSaving: boolean;
  isRunning: boolean;
  canAuthor: boolean;
  canEdit: boolean;
  isAdmin: boolean;
  hasDiagnostics: boolean;
  hasDraftName: boolean;
  report: ReportDto | undefined;
  hasRun: boolean;
  isExporting: boolean;
  shareUrl: string;
  visibility: "private" | "shared";
  isOfficial: boolean;
  inspectorOpen: boolean;
  onDiscard: () => void;
  onOpenBoard: () => void;
  onOpenVersions: () => void;
  onExportCsv: () => void;
  onOpenSaveAs: () => void;
  onSave: () => void;
  onToggleVisibility: () => void;
  onToggleOfficial: () => void;
  onToggleArchive: () => void;
  onOpenInspector: () => void;
}): React.ReactElement {
  return (
    <>
      {fromBoard ? (
        <HeaderTextAction render={<Link to="/boards/$boardId" params={{ boardId: fromBoard }} />}>
          <ArrowLeftIcon aria-hidden="true" />
          返回看板
        </HeaderTextAction>
      ) : null}
      {dirty ? (
        <Button disabled={isSaving || isRunning} onClick={onDiscard} variant="tertiary">
          <RotateCcwIcon aria-hidden="true" />
          放弃改动
        </Button>
      ) : null}

      {report ? (
        <CopyButton
          copiedLabel="已复制链接"
          hint="复制报告共享链接"
          label="复制共享链接"
          value={shareUrl}
        />
      ) : null}

      {report && canAuthor && !report.archived_at ? (
        <HeaderTextAction onClick={onOpenBoard}>
          <BookmarkPlusIcon aria-hidden="true" />
          添加到看板
        </HeaderTextAction>
      ) : null}

      {report && canEdit ? (
        <HeaderTextAction onClick={onOpenVersions}>
          <HistoryIcon aria-hidden="true" />
          版本历史
        </HeaderTextAction>
      ) : null}

      {hasRun ? (
        <HeaderTextAction disabled={isExporting} onClick={onExportCsv}>
          <DownloadIcon aria-hidden="true" />
          导出 CSV
        </HeaderTextAction>
      ) : null}

      {canAuthor ? (
        <Button disabled={isSaving || hasDiagnostics} onClick={onOpenSaveAs} variant="tertiary">
          <CopyPlusIcon aria-hidden="true" />
          另存为
        </Button>
      ) : null}

      {canEdit ? (
        <Button
          disabled={isSaving || hasDiagnostics || !hasDraftName || (Boolean(report) && !dirty)}
          loading={isSaving}
          onClick={onSave}
          variant="primary"
        >
          <SaveIcon aria-hidden="true" />
          保存
        </Button>
      ) : null}

      {report && canEdit ? (
        <HeaderMenu label="更多报告操作">
          <MenuItem onClick={onToggleVisibility}>
            <EyeIcon aria-hidden="true" />
            {visibility === "shared" ? "改为仅自己可见" : "改为团队共享"}
          </MenuItem>
          {isAdmin ? (
            <MenuItem onClick={onToggleOfficial}>
              <StarIcon aria-hidden="true" />
              {isOfficial ? "取消官方推荐" : "设为官方推荐"}
            </MenuItem>
          ) : null}
          <MenuItem onClick={onToggleArchive}>
            {report.archived_at ? (
              <>
                <ArchiveRestoreIcon aria-hidden="true" />
                恢复报告
              </>
            ) : (
              <>
                <ArchiveIcon aria-hidden="true" />
                归档报告
              </>
            )}
          </MenuItem>
        </HeaderMenu>
      ) : null}

      {!inspectorOpen ? (
        <HeaderIconButton label="展开配置栏" onClick={onOpenInspector}>
          <PanelRightIcon aria-hidden="true" />
        </HeaderIconButton>
      ) : null}
    </>
  );
}
