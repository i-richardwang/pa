import type { BoardDto } from "@pa/semantic";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  LockIcon,
  PlusIcon,
  Settings2Icon,
  StarIcon,
  UsersIcon,
} from "lucide-react";
import { useMemo, type ReactElement, useEffect, useState } from "react";
import {
  Button,
  CopyButton,
  HeaderMenu,
  HeaderTextAction,
  MenuItem,
  Popover,
  PopoverPopup,
  PopoverTrigger,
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

type BoardTitlebarProps = {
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
  onOpenAddTile: () => void;
  onRequestDiscard: () => void;
  onSave: () => void;
  onEnterEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onVisibilityChange: (visibility: BoardDto["visibility"]) => void;
  onOfficialChange: (isOfficial: boolean) => void;
  onOrgFilterEnabledChange: (enabled: boolean) => void;
};

// 只写入应用外框的面包屑与标题栏动作槽，自身不渲染内容。
export function BoardTitlebar({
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
  onOpenAddTile,
  onRequestDiscard,
  onSave,
  onEnterEdit,
  onArchive,
  onRestore,
  onVisibilityChange,
  onOfficialChange,
  onOrgFilterEnabledChange,
}: BoardTitlebarProps): null {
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
  const visibility = board?.visibility;
  const isOfficial = board?.is_official ?? false;
  const draftVisibility = draft?.visibility;
  const draftOfficial = draft?.is_official ?? false;
  const draftOrgFilterEnabled = draft?.default_filters.org_filter_enabled !== false;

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
      if (editing && draftVisibility) {
        return (
          <>
            <HeaderTextAction disabled={saving} onClick={onOpenAddTile}>
              <PlusIcon aria-hidden="true" />
              添加瓦片
            </HeaderTextAction>
            <BoardSettingsPopover
              disabled={saving}
              isAdmin={isAdmin}
              isOfficial={draftOfficial}
              onOfficialChange={onOfficialChange}
              onOrgFilterEnabledChange={onOrgFilterEnabledChange}
              onVisibilityChange={onVisibilityChange}
              orgFilterEnabled={draftOrgFilterEnabled}
              visibility={draftVisibility}
            />
            <HeaderTextAction disabled={saving} onClick={onRequestDiscard}>
              放弃改动
            </HeaderTextAction>
            <Button
              disabled={saving || !canSaveName}
              loading={saving}
              onClick={onSave}
              variant="primary"
            >
              保存看板
            </Button>
          </>
        );
      }
      return (
        <>
          {visibility ? (
            <BoardStatus isArchived={isArchived} isOfficial={isOfficial} visibility={visibility} />
          ) : null}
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
            <Button loading={restoring} onClick={onRestore} variant="primary">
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
      isAdmin,
      isArchived,
      visibility,
      isOfficial,
      draftVisibility,
      draftOfficial,
      draftOrgFilterEnabled,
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
      onVisibilityChange,
      onOfficialChange,
      onOrgFilterEnabledChange,
    ]),
  );

  return null;
}

function BoardStatus({
  visibility,
  isOfficial,
  isArchived,
}: {
  visibility: BoardDto["visibility"];
  isOfficial: boolean;
  isArchived: boolean;
}): ReactElement {
  return (
    <ul
      aria-label="看板状态"
      className="hidden items-center gap-3 px-2 text-secondary sm:flex [&_svg]:size-4 [&_svg]:shrink-0"
      data-slot="board-status"
    >
      {isArchived ? <li>已归档</li> : null}
      {isOfficial ? (
        <li className="inline-flex items-center gap-1.5">
          <StarIcon aria-hidden="true" />
          官方推荐
        </li>
      ) : null}
      <li className="inline-flex items-center gap-1.5">
        {visibility === "shared" ? (
          <UsersIcon aria-hidden="true" />
        ) : (
          <LockIcon aria-hidden="true" />
        )}
        {visibility === "shared" ? "团队共享" : "仅自己"}
      </li>
    </ul>
  );
}

function BoardSettingsPopover({
  visibility,
  isOfficial,
  orgFilterEnabled,
  isAdmin,
  disabled,
  onVisibilityChange,
  onOfficialChange,
  onOrgFilterEnabledChange,
}: {
  visibility: BoardDto["visibility"];
  isOfficial: boolean;
  orgFilterEnabled: boolean;
  isAdmin: boolean;
  disabled: boolean;
  onVisibilityChange: (visibility: BoardDto["visibility"]) => void;
  onOfficialChange: (isOfficial: boolean) => void;
  onOrgFilterEnabledChange: (enabled: boolean) => void;
}): ReactElement {
  return (
    <Popover>
      <PopoverTrigger render={<HeaderTextAction disabled={disabled} />}>
        <Settings2Icon aria-hidden="true" />
        看板设置
      </PopoverTrigger>
      <PopoverPopup align="end" aria-label="看板设置" width="medium">
        <div className="flex flex-col gap-5 p-3" data-slot="board-settings">
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-tertiary text-xs md:text-2xs">可见性</span>
            <Select
              items={VISIBILITY_OPTIONS}
              onValueChange={(value) => {
                if (value === "private" || value === "shared") {
                  onVisibilityChange(value);
                }
              }}
              value={visibility}
            >
              <SelectTrigger aria-label="可见性" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {VISIBILITY_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="flex min-w-0 flex-col gap-2.5">
            {isAdmin ? (
              <label
                className="flex cursor-pointer items-center justify-between gap-3"
                htmlFor="board-official-switch"
              >
                官方推荐
                <Switch
                  checked={isOfficial}
                  id="board-official-switch"
                  onCheckedChange={(checked) => onOfficialChange(checked === true)}
                />
              </label>
            ) : null}
            <label
              className="flex cursor-pointer items-center justify-between gap-3"
              htmlFor="board-org-filter-switch"
            >
              允许组织筛选
              <Switch
                checked={orgFilterEnabled}
                id="board-org-filter-switch"
                onCheckedChange={(checked) => onOrgFilterEnabledChange(checked === true)}
              />
            </label>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
