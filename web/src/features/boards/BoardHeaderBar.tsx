import type { BoardDto } from "@pa/semantic";
import { ArchiveIcon, ArchiveRestoreIcon, PlusIcon, RefreshCwIcon, StarIcon } from "lucide-react";
import { useMemo, type ReactElement, type ReactNode, useEffect, useState } from "react";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  CopyButton,
  EditableText,
  HeaderMenu,
  HeaderTextAction,
  MenuItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SHELL_PATHS,
  Switch,
  useSetDetailCrumb,
  useSetTitlebarActions,
} from "#/ui/index";
import type { BoardDraftState } from "./board_draft";

const VISIBILITY_OPTIONS = [
  { label: "仅自己", value: "private" },
  { label: "团队共享", value: "shared" },
] as const;

type BoardHeaderBarProps = {
  board: BoardDto | null;
  draft: BoardDraftState | null;
  editing: boolean;
  editable: boolean;
  isAdmin: boolean;
  isArchived: boolean;
  relativeBoardHref: string;
  saving: boolean;
  archiving: boolean;
  restoring: boolean;
  saveError: string | null;
  conflictDetected: boolean;
  onOpenAddTile: () => void;
  onRequestDiscard: () => void;
  onSave: () => void;
  onEnterEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onReloadLatest: () => void;
  onNameChange: (name: string) => void;
  onVisibilityChange: (visibility: BoardDto["visibility"]) => void;
  onOfficialChange: (isOfficial: boolean) => void;
  onOrgFilterEnabledChange: (enabled: boolean) => void;
  children?: ReactNode;
};

export function BoardHeaderBar({
  board,
  draft,
  editing,
  editable,
  isAdmin,
  isArchived,
  relativeBoardHref,
  saving,
  archiving,
  restoring,
  saveError,
  conflictDetected,
  onOpenAddTile,
  onRequestDiscard,
  onSave,
  onEnterEdit,
  onArchive,
  onRestore,
  onReloadLatest,
  onNameChange,
  onVisibilityChange,
  onOfficialChange,
  onOrgFilterEnabledChange,
  children,
}: BoardHeaderBarProps): ReactElement | null {
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
    }
  }, []);

  const shareUrl = origin ? `${origin}${relativeBoardHref}` : relativeBoardHref;
  const boardTitle = (editing && draft ? draft.name : board?.name) || "看板";
  const hasBoard = board !== null;
  const canSaveName = Boolean(draft && draft.name.trim().length > 0);

  useSetDetailCrumb(
    useMemo(
      () => ({
        parentHref: SHELL_PATHS.boards,
        parentLabel: "看板",
        current: boardTitle,
      }),
      [boardTitle],
    ),
  );

  useSetTitlebarActions(
    useMemo(() => {
      if (!hasBoard) return null;
      if (editing) {
        return (
          <>
            <HeaderTextAction disabled={saving} onClick={onOpenAddTile}>
              <PlusIcon aria-hidden="true" />
              添加瓦片
            </HeaderTextAction>
            <HeaderTextAction disabled={saving} onClick={onRequestDiscard}>
              放弃改动
            </HeaderTextAction>
            <Button
              disabled={saving || !canSaveName}
              loading={saving}
              onClick={onSave}
              variant="filled"
            >
              保存看板
            </Button>
          </>
        );
      }
      return (
        <>
          <CopyButton
            copiedLabel="已复制"
            hint="复制当前筛选视图的分享链接"
            label="复制链接"
            responsiveLabel
            value={shareUrl}
          />
          {editable && !isArchived ? (
            <HeaderTextAction onClick={onEnterEdit}>编辑看板</HeaderTextAction>
          ) : null}
          {editable && isArchived ? (
            <Button loading={restoring} onClick={onRestore} variant="filled">
              <ArchiveRestoreIcon aria-hidden="true" />
              恢复看板
            </Button>
          ) : null}
          {editable && !isArchived ? (
            <HeaderMenu label="更多看板操作">
              <MenuItem disabled={archiving} onClick={onArchive}>
                <ArchiveIcon aria-hidden="true" />
                归档看板
              </MenuItem>
            </HeaderMenu>
          ) : null}
        </>
      );
    }, [
      hasBoard,
      editing,
      canSaveName,
      editable,
      isArchived,
      shareUrl,
      saving,
      archiving,
      restoring,
      onOpenAddTile,
      onRequestDiscard,
      onSave,
      onEnterEdit,
      onArchive,
      onRestore,
    ]),
  );

  if (!board) return null;

  const displayedOfficial = editing && draft ? draft.is_official : board.is_official;
  const displayedVisibility = editing && draft ? draft.visibility : board.visibility;

  return (
    <div className="mb-6 flex flex-col gap-4" data-slot="board-hero">
      <div className="flex flex-wrap items-center gap-2.5">
        {editing && draft ? (
          <div className="min-w-0 flex-1">
            <EditableText
              aria-label="看板名称"
              className="font-medium text-primary text-2xl"
              maxLength={100}
              onValueChange={onNameChange}
              placeholder="输入看板名称"
              value={draft.name}
            />
          </div>
        ) : (
          <h1 className="min-w-0 flex-1 truncate font-medium text-primary text-2xl">
            {board.name}
          </h1>
        )}

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {displayedOfficial ? (
            <Badge variant="default">
              <StarIcon aria-hidden="true" />
              官方推荐
            </Badge>
          ) : null}
          <Badge variant="default">
            {displayedVisibility === "shared" ? "团队共享" : "仅自己"}
          </Badge>
          {isArchived ? <Badge variant="warning">已归档</Badge> : null}
        </div>
      </div>

      {editing && draft ? (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-trans-10 bg-trans-2 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-secondary text-2xs">可见性</span>
            <Select
              items={VISIBILITY_OPTIONS}
              onValueChange={(value) => {
                if (value === "private" || value === "shared") {
                  onVisibilityChange(value);
                }
              }}
              value={draft.visibility}
            >
              <SelectTrigger aria-label="可见性" className="w-28" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="private">仅自己</SelectItem>
                <SelectItem value="shared">团队共享</SelectItem>
              </SelectPopup>
            </Select>
          </div>

          {isAdmin ? (
            <label
              className="flex cursor-pointer items-center gap-2 text-primary text-2xs"
              htmlFor="board-official-switch"
            >
              <Switch
                checked={draft.is_official}
                id="board-official-switch"
                onCheckedChange={(checked) => onOfficialChange(checked === true)}
              />
              官方推荐
            </label>
          ) : null}

          <label
            className="flex cursor-pointer items-center gap-2 text-primary text-2xs"
            htmlFor="board-org-filter-switch"
          >
            <Switch
              checked={draft.default_filters.org_filter_enabled !== false}
              id="board-org-filter-switch"
              onCheckedChange={(checked) => onOrgFilterEnabledChange(checked === true)}
            />
            允许组织筛选
          </label>
        </div>
      ) : null}

      {isArchived ? (
        <Alert variant="warning">
          <AlertTitle>此看板已归档</AlertTitle>
          <AlertDescription>恢复后可重新查看数据或继续编辑。</AlertDescription>
        </Alert>
      ) : null}

      {saveError ? (
        <Alert variant="error">
          <AlertTitle>
            {conflictDetected ? "看板版本冲突（已被其他人更新）" : "保存失败"}
          </AlertTitle>
          <AlertDescription>{saveError}</AlertDescription>
          {conflictDetected ? (
            <AlertAction>
              <Button onClick={onReloadLatest} size="compact" variant="default">
                <RefreshCwIcon aria-hidden="true" />
                重新载入最新版本
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}

      {children}
    </div>
  );
}
