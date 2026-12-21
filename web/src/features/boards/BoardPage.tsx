import type {
  BoardTileView,
  BoardView,
  BoardVisibility,
  OrgScope,
  OrgSelection,
} from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveIcon,
  BuildingIcon,
  CalendarIcon,
  LockIcon,
  PlusIcon,
  SettingsIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { type FormEvent, type ReactElement, useEffect, useId, useMemo, useState } from "react";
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
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Field,
  FieldLabel,
  Form,
  HeaderTextAction,
  Input,
  MonthPickerDialog,
  OrgTree,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  RadioField,
  RadioGroup,
  SwitchField,
  Textarea,
  toastManager,
  useSetDetailCrumb,
  useSetTitlebarActions,
} from "#/ui/index";
import {
  type BoardViewport,
  EMPTY_VIEWPORT,
  latestWatermarkOf,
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [markdown, setMarkdown] = useState<{ tile: MarkdownTile | null } | null>(null);
  const [comparing, setComparing] = useState<ArtifactTile | null>(null);
  const [freezeOpen, setFreezeOpen] = useState(false);
  const [monthOpen, setMonthOpen] = useState(false);
  const updateError = errorText(update.error);
  const latestWatermark = useMemo(
    () => latestWatermarkOf(workspace.data?.sources),
    [workspace.data?.sources],
  );
  const showLatestPreviewToggle = board.preset === "report" || board.has_drift || viewport.latest;

  function saveTiles(tiles: TileInput[], onSaved?: () => void): void {
    update.mutate(
      { id: board.id, patch: { revision: board.revision, tiles } },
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
            <HeaderTextAction onClick={() => setSettingsOpen(true)}>
              <SettingsIcon aria-hidden="true" />
              看板设置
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
        {board.preset === "report" ? (
          <Badge variant="neutral">口径与数据已锁定</Badge>
        ) : latestWatermark ? (
          <Badge variant="neutral">数据截止 {latestWatermark}</Badge>
        ) : null}
        {board.has_drift ? <Badge variant="warning">有视图可升级</Badge> : null}
        {board.archived ? <Badge variant="warning">已归档</Badge> : null}
        <span className="flex-1" />
        <ViewportBar
          onMonthOpen={() => setMonthOpen(true)}
          onViewportChange={setViewport}
          showLatestPreview={showLatestPreviewToggle}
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
          description="可直接挑选官方视图与官方指标上板，或从已存视图中添加。"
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
        onAdd={({ artifactId, size }) =>
          saveTiles(
            reflowTiles([
              ...current,
              {
                kind: "artifact",
                artifact_id: artifactId,
                layout: nextTileLayout(board.tiles, size),
              },
            ]),
            () => setAddOpen(false),
          )
        }
        onOpenChange={setAddOpen}
        open={addOpen}
        pending={update.isPending}
        reportBoard={board.preset === "report"}
        sharedBoard={board.visibility === "shared"}
      />
      <BoardSettingsDialog board={board} onOpenChange={setSettingsOpen} open={settingsOpen} />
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
              : reflowTiles([
                  ...current,
                  {
                    kind: "markdown",
                    markdown_text: text,
                    layout: nextTileLayout(board.tiles, { w: 12, h: 3 }),
                  },
                ]),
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

function BoardSettingsDialog({
  board,
  open,
  onOpenChange,
}: {
  board: BoardView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const fieldId = useId();
  const update = useUpdateBoardMutation();
  const { reset } = update;
  const [title, setTitle] = useState(board.title);
  const [description, setDescription] = useState(board.description ?? "");
  const [visibility, setVisibility] = useState<BoardVisibility>(board.visibility);
  const formError = errorText(update.error);

  useEffect(() => {
    if (!open) return;
    reset();
    setTitle(board.title);
    setDescription(board.description ?? "");
    setVisibility(board.visibility);
  }, [open, reset, board.title, board.description, board.visibility]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || update.isPending) return;
    try {
      await update.mutateAsync({
        id: board.id,
        patch: {
          revision: board.revision,
          title: trimmed,
          description: description.trim() || null,
          visibility,
        },
      });
      toastManager.add({ type: "success", title: "已更新看板设置" });
      onOpenChange(false);
    } catch {
      // Surfaced via update.error.
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>看板设置</DialogTitle>
          <DialogDescription>修改看板名称、说明或团队可见范围。</DialogDescription>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="grid gap-4">
            {formError ? (
              <Alert variant="error">
                <AlertTitle>{formError}</AlertTitle>
              </Alert>
            ) : null}
            <Field>
              <FieldLabel htmlFor={`${fieldId}-title`}>看板名称</FieldLabel>
              <Input
                autoFocus
                id={`${fieldId}-title`}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                required
                value={title}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-desc`}>看板简介（可选）</FieldLabel>
              <Textarea
                id={`${fieldId}-desc`}
                maxLength={2000}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                value={description}
              />
            </Field>
            <RadioGroup<BoardVisibility>
              layout="wrap"
              onValueChange={setVisibility}
              value={visibility}
            >
              <RadioField label="仅自己" value="private" />
              <RadioField label="团队共享（看板内视图须均为团队共享）" value="shared" />
            </RadioGroup>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button
              disabled={!title.trim()}
              loading={update.isPending}
              type="submit"
              variant="primary"
            >
              保存设置
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}

/** Narrows every tile at once: an org filter within the caller's grant, a trial month, or latest preview. */
function ViewportBar({
  viewport,
  showLatestPreview,
  onViewportChange,
  onMonthOpen,
}: {
  viewport: BoardViewport;
  showLatestPreview: boolean;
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
        {viewport.month ? `观察月：${viewport.month}` : "默认时点"}
      </Button>
      {showLatestPreview ? (
        <SwitchField
          checked={viewport.latest}
          label="预览最新数据"
          onCheckedChange={(latest) => onViewportChange({ ...viewport, latest })}
        />
      ) : null}
      {viewport.org || viewport.month || viewport.latest ? (
        <Button onClick={() => onViewportChange(EMPTY_VIEWPORT)} size="xs" variant="tertiary">
          <XIcon aria-hidden="true" />
          重置
        </Button>
      ) : null}
    </div>
  );
}
