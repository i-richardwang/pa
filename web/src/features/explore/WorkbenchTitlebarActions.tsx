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
  canAuthor,
  canEdit,
  isAdmin,
  incompleteReason,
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
  canAuthor: boolean;
  canEdit: boolean;
  isAdmin: boolean;
  /** 配置不完整时的首条原因；存在时不能保存。 */
  incompleteReason: string | undefined;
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
      {report && canAuthor && !report.archived_at ? (
        <HeaderTextAction onClick={onOpenBoard}>
          <BookmarkPlusIcon aria-hidden="true" />
          添加到看板
        </HeaderTextAction>
      ) : null}

      {dirty ? (
        <HeaderIconButton
          label="放弃改动"
          onClick={onDiscard}
          unavailableReason={isSaving ? "正在保存" : undefined}
        >
          <RotateCcwIcon aria-hidden="true" />
        </HeaderIconButton>
      ) : null}
      {report ? (
        <CopyButton
          circular
          copiedLabel="已复制链接"
          hint="复制报告链接"
          iconOnly
          label="复制链接"
          size="icon"
          value={shareUrl}
        />
      ) : null}
      {hasRun ? (
        <HeaderIconButton
          label="导出 CSV"
          onClick={onExportCsv}
          unavailableReason={isExporting ? "正在导出" : undefined}
        >
          <DownloadIcon aria-hidden="true" />
        </HeaderIconButton>
      ) : null}
      {report && canEdit ? (
        <HeaderIconButton label="版本历史" onClick={onOpenVersions}>
          <HistoryIcon aria-hidden="true" />
        </HeaderIconButton>
      ) : null}
      {canAuthor ? (
        <HeaderIconButton
          label="另存为"
          onClick={onOpenSaveAs}
          unavailableReason={isSaving ? "正在保存" : incompleteReason}
        >
          <CopyPlusIcon aria-hidden="true" />
        </HeaderIconButton>
      ) : null}

      {canEdit ? (
        <Button
          disabled={
            isSaving || Boolean(incompleteReason) || !hasDraftName || (Boolean(report) && !dirty)
          }
          loading={isSaving}
          onClick={onSave}
          variant="primary"
        >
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
