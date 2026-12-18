import type { BoardTileView, BoardView, OrgScope, OrgSelection } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveIcon,
  BuildingIcon,
  CalendarIcon,
  LockIcon,
  PlusIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  boardQueryOptions,
  orgDirectoryQueryOptions,
  useArchiveBoardMutation,
  useFreezeBoardMutation,
  useUpdateBoardMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  HeaderTextAction,
  MonthPickerDialog,
  OrgTree,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SwitchField,
  toastManager,
  useSetDetailCrumb,
  useSetTitlebarActions,
} from "#/ui/index";
import {
  type BoardViewport,
  EMPTY_VIEWPORT,
  moveTile,
  nextTileLayout,
  orgScopeFilterLabel,
  PRESET_LABELS,
  reflowTiles,
  resizeTile,
  type TileInput,
  toTileInputs,
} from "./board_model";
import { BoardTile, type TileActions } from "./BoardTile";
import { DriftCompareSheet } from "./DriftCompareSheet";
import { AddArtifactDialog, MarkdownTileDialog } from "./TileDialogs";

type ArtifactTile = Extract<BoardTileView, { kind: "artifact"; available: true }>;
type MarkdownTile = Extract<BoardTileView, { kind: "markdown" }>;

export function BoardPage({
  boardId,
  onNavigateList,
  onOpenArtifactInStudio,
}: {
  boardId: string;
  onNavigateList: () => void;
  onOpenArtifactInStudio: (artifactId: string) => void;
}): ReactElement {
  const board = useQuery(boardQueryOptions(boardId));
  const error = errorText(board.error);

  useSetDetailCrumb(
    useMemo(
      () =>
        board.data
          ? {
              parentHref: "/boards",
              parentLabel: "看板",
              current: board.data.title,
              onParentNavigate: onNavigateList,
            }
          : null,
      [board.data, onNavigateList],
    ),
  );

  if (error) {
    return (
      <Alert variant="error">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  }
  if (!board.data) return <LoadingMark className="py-24" />;
  return (
    <BoardCanvas
      board={board.data}
      onArchived={onNavigateList}
      onOpenArtifactInStudio={onOpenArtifactInStudio}
    />
  );
}

function BoardCanvas({
  board,
  onArchived,
  onOpenArtifactInStudio,
}: {
  board: BoardView;
  onArchived: () => void;
  onOpenArtifactInStudio: (artifactId: string) => void;
}): ReactElement {
  const editable = board.owner === "self" && !board.archived;
  const workspace = useQuery(workspaceQueryOptions);
  const update = useUpdateBoardMutation();
  const freeze = useFreezeBoardMutation();
  const { mutate: archiveBoard, isPending: archiving } = useArchiveBoardMutation();
  const [viewport, setViewport] = useState<BoardViewport>(EMPTY_VIEWPORT);
  const [addOpen, setAddOpen] = useState(false);
  const [markdown, setMarkdown] = useState<{ tile: MarkdownTile | null } | null>(null);
  const [comparing, setComparing] = useState<ArtifactTile | null>(null);
  const [freezeOpen, setFreezeOpen] = useState(false);
  const [monthOpen, setMonthOpen] = useState(false);
  const updateError = errorText(update.error);

  function saveTiles(tiles: TileInput[], onSaved?: () => void): void {
    update.mutate(
      { id: board.id, patch: { tiles } },
      {
        onSuccess: () => onSaved?.(),
        onError: (reason) =>
          toastManager.add({ type: "error", title: errorText(reason) ?? "保存看板失败" }),
      },
    );
  }

  const current = toTileInputs(board.tiles);
  const actions: TileActions = {
    onResize: (tile, w) =>
      saveTiles(
        reflowTiles(
          current.map((input) =>
            input.id === tile.id ? { ...input, layout: resizeTile(input.layout, w) } : input,
          ),
        ),
      ),
    onMove: (tile, direction) => saveTiles(moveTile(current, tile.id, direction)),
    onRemove: (tile) => saveTiles(reflowTiles(current.filter((input) => input.id !== tile.id))),
    onEditText: (tile) => setMarkdown({ tile }),
    onCompare: setComparing,
    onOpenInStudio: onOpenArtifactInStudio,
  };
  const dropped = board.tiles.length - current.length;

  useSetTitlebarActions(
    useMemo(
      () =>
        editable ? (
          <>
            <HeaderTextAction onClick={() => setAddOpen(true)}>
              <PlusIcon aria-hidden="true" />
              添加视图
            </HeaderTextAction>
            <HeaderTextAction onClick={() => setMarkdown({ tile: null })}>
              <TypeIcon aria-hidden="true" />
              添加文本
            </HeaderTextAction>
            {board.preset === "dashboard" ? (
              <HeaderTextAction onClick={() => setFreezeOpen(true)}>
                <LockIcon aria-hidden="true" />
                冻结为汇报
              </HeaderTextAction>
            ) : null}
            <HeaderTextAction
              disabled={archiving}
              onClick={() =>
                archiveBoard(board.id, {
                  onSuccess: () => {
                    toastManager.add({ type: "success", title: `已归档看板「${board.title}」` });
                    onArchived();
                  },
                })
              }
            >
              <ArchiveIcon aria-hidden="true" />
              归档
            </HeaderTextAction>
          </>
        ) : null,
      [editable, board.preset, board.id, board.title, archiveBoard, archiving, onArchived],
    ),
  );

  return (
    <div className="flex flex-col gap-4 pb-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={board.preset === "report" ? "success" : "neutral"}>
          {PRESET_LABELS[board.preset]}
        </Badge>
        <Badge>{board.visibility === "shared" ? "团队共享" : "仅自己"}</Badge>
        {workspace.data?.publication_version ? (
          <Badge variant="neutral">数据版本 {workspace.data.publication_version}</Badge>
        ) : null}
        {board.has_drift ? <Badge variant="warning">有视图可升级</Badge> : null}
        {board.archived ? <Badge variant="warning">已归档</Badge> : null}
        <span className="flex-1" />
        <ViewportBar
          onMonthOpen={() => setMonthOpen(true)}
          onViewportChange={setViewport}
          viewport={viewport}
        />
      </div>
      {board.description ? <p className="text-secondary text-xs">{board.description}</p> : null}
      {editable && dropped > 0 ? (
        <Alert variant="warning">
          <AlertTitle>有 {dropped} 张视图已不可用，下次调整布局时会从看板移除。</AlertTitle>
        </Alert>
      ) : null}
      {updateError ? (
        <Alert variant="error">
          <AlertTitle>{updateError}</AlertTitle>
        </Alert>
      ) : null}

      {board.tiles.length === 0 ? (
        <EmptyPanel
          action={
            editable ? (
              <Button onClick={() => setAddOpen(true)} variant="primary">
                <PlusIcon aria-hidden="true" />
                添加视图
              </Button>
            ) : undefined
          }
          description="在探索页保存视图或直接点击「添加到看板」，即可组合成经营看板。"
          text="看板还是空的"
        />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
          {board.tiles.map((tile, index) => (
            <BoardTile
              actions={actions}
              boardId={board.id}
              canMoveNext={index < board.tiles.length - 1}
              canMovePrev={index > 0}
              editable={editable}
              key={tile.id}
              tile={tile}
              viewport={viewport}
            />
          ))}
        </div>
      )}

      <AddArtifactDialog
        error={updateError}
        onOpenChange={setAddOpen}
        onPick={(artifact) =>
          saveTiles(
            [
              ...current,
              { kind: "artifact", artifact_id: artifact.id, layout: nextTileLayout(board.tiles) },
            ],
            () => setAddOpen(false),
          )
        }
        open={addOpen}
        pending={update.isPending}
        reportBoard={board.preset === "report"}
        sharedBoard={board.visibility === "shared"}
      />
      <MarkdownTileDialog
        error={updateError}
        initialText={markdown?.tile?.markdown_text ?? ""}
        onOpenChange={(open) => !open && setMarkdown(null)}
        onSubmit={(text) => {
          const editing = markdown?.tile;
          saveTiles(
            editing
              ? current.map((input) =>
                  input.id === editing.id && input.kind === "markdown"
                    ? { ...input, markdown_text: text }
                    : input,
                )
              : [
                  ...current,
                  {
                    kind: "markdown",
                    markdown_text: text,
                    layout: nextTileLayout(board.tiles, { w: 12, h: 3 }),
                  },
                ],
            () => setMarkdown(null),
          );
        }}
        open={markdown != null}
        pending={update.isPending}
      />
      <DriftCompareSheet
        boardId={board.id}
        canUpgrade={comparing?.artifact.owner === "self"}
        onClose={() => setComparing(null)}
        tile={comparing}
      />
      <MonthPickerDialog
        label="观察月份"
        onOpenChange={setMonthOpen}
        onValueChange={(month) => setViewport((v) => ({ ...v, month }))}
        open={monthOpen}
        value={viewport.month ?? ""}
      />
      <Dialog onOpenChange={setFreezeOpen} open={freezeOpen}>
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>冻结为定稿汇报</DialogTitle>
            <DialogDescription>
              每张视图将锁定当前的口径版本、数据发布与观察时点，确保后续随时复现同一份汇报口径。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button
              loading={freeze.isPending}
              onClick={() =>
                freeze.mutate(board.id, {
                  onSuccess: () => {
                    setFreezeOpen(false);
                    toastManager.add({ type: "success", title: "已冻结为定稿汇报" });
                  },
                  onError: (reason) =>
                    toastManager.add({ type: "error", title: errorText(reason) ?? "冻结失败" }),
                })
              }
              variant="primary"
            >
              冻结
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

/** Narrows every tile at once: an org filter within the caller's grant, a trial month, or latest pins. */
function ViewportBar({
  viewport,
  onViewportChange,
  onMonthOpen,
}: {
  viewport: BoardViewport;
  onViewportChange: (next: BoardViewport) => void;
  onMonthOpen: () => void;
}): ReactElement {
  const directory = useQuery(orgDirectoryQueryOptions);
  const selection: OrgSelection = viewport.org?.kind === "scoped" ? viewport.org : {};
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Popover>
        <PopoverTrigger render={<Button size="xs" variant="secondary" />}>
          <BuildingIcon aria-hidden="true" />
          {orgScopeFilterLabel(viewport.org)}
        </PopoverTrigger>
        <PopoverPopup align="end" className="w-80">
          <OrgTree
            directory={directory.data}
            error={errorText(directory.error) ?? undefined}
            isLoading={directory.isPending}
            maxHeightClassName="max-h-72"
            onChange={(next) => {
              const count = (next.organizations?.length ?? 0) + (next.department_ids?.length ?? 0);
              const org: OrgScope | null = count > 0 ? { kind: "scoped", ...next } : null;
              onViewportChange({ ...viewport, org });
            }}
            value={{
              organizations: selection.organizations,
              department_ids: selection.department_ids,
            }}
          />
        </PopoverPopup>
      </Popover>
      <Button onClick={onMonthOpen} size="xs" variant="secondary">
        <CalendarIcon aria-hidden="true" />
        {viewport.month ? `试算 ${viewport.month}` : "按视图时点"}
      </Button>
      <SwitchField
        checked={viewport.latest}
        label="查看最新版本"
        onCheckedChange={(latest) => onViewportChange({ ...viewport, latest })}
      />
      {viewport.org || viewport.month || viewport.latest ? (
        <Button onClick={() => onViewportChange(EMPTY_VIEWPORT)} size="xs" variant="tertiary">
          <XIcon aria-hidden="true" />
          重置
        </Button>
      ) : null}
    </div>
  );
}
