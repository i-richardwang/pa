import type { OrgScope, OrgSelection } from "@pa/kernel/protocol";
import type { BoardTileView, BoardView, BoardVisibility } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import { copyText } from "#/lib/clipboard";
import { errorText } from "#/lib/errors";
import {
  boardQueryOptions,
  orgDirectoryQueryOptions,
  useCreateBoardMutation,
  useCloneFreezeBoardMutation,
  useBatchUpgradeBoardMutation,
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
  batchUpgradeToast,
  EMPTY_VIEWPORT,
  GRID_COLUMNS,
  latestWatermarkOf,
  nextTileLayout,
  orgScopeFilterLabel,
  PRESET_LABELS,
  placeTile,
  readingOrder,
  settleTiles,
  shiftTile,
  type TileInput,
  tileGridStyle,
  toTileInputs,
} from "./board_model";
import { ArchiveBoardDialog } from "./ArchiveBoardDialog";
import { BoardTile, type TileActions } from "./BoardTile";
import { DriftCompareSheet } from "./DriftCompareSheet";
import { AddArtifactDialog, MarkdownTileDialog } from "./TileDialogs";

type ArtifactTile = Extract<BoardTileView, { kind: "artifact"; available: true }>;
type MarkdownTile = Extract<BoardTileView, { kind: "markdown" }>;

/** The grid cell under the pointer, measured from the board grid's own tracks. */
function gridCell(handle: Element, pointer: { clientX: number; clientY: number }) {
  const grid = handle.closest("[data-board-grid]");
  if (!grid) return null;
  const rect = grid.getBoundingClientRect();
  const css = getComputedStyle(grid);
  const gap = parseFloat(css.columnGap);
  return {
    x: Math.floor(((pointer.clientX - rect.left) * GRID_COLUMNS) / (rect.width + gap)),
    y: Math.floor((pointer.clientY - rect.top) / (parseFloat(css.gridAutoRows) + gap)),
  };
}

type BoardNavigation = {
  viewport: BoardViewport;
  onViewportChange: (v: BoardViewport) => void;
  onOpenBoard: (id: string) => void;
};
export function BoardPage({
  ...props
}: BoardNavigation & {
  boardId: string;
  onNavigateList: () => void;
  onOpenArtifactInStudio: (artifactId: string) => void;
}): ReactElement {
  const { boardId, onNavigateList, onOpenArtifactInStudio, ...navigation } = props;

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
      {...navigation}
      board={board.data}
      onArchived={onNavigateList}
      onOpenArtifactInStudio={onOpenArtifactInStudio}
    />
  );
}

function BoardCanvas({
  viewport,
  onViewportChange: setViewport,
  onOpenBoard,
  board,
  onArchived,
  onOpenArtifactInStudio,
}: BoardNavigation & {
  board: BoardView;
  onArchived: () => void;
  onOpenArtifactInStudio: (artifactId: string) => void;
}): ReactElement {
  const [present, setPresent] = useState(false);
  useEffect(() => {
    if (!present) return;
    const exit = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPresent(false);
    };
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [present]);
  const editable = !present && board.owner === "self" && !board.archived;
  const workspace = useQuery(workspaceQueryOptions);
  const update = useUpdateBoardMutation();
  const freeze = useFreezeBoardMutation();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const clone = useCloneFreezeBoardMutation();
  const batch = useBatchUpgradeBoardMutation();
  const create = useCreateBoardMutation();
  const [inPlace, setInPlace] = useState(false);
  const [copyTitle, setCopyTitle] = useState<string>();
  const [upgrading, setUpgrading] = useState(false);
  const [drop, setDrop] = useState<{ x: number; y: number; id: string; tiles: TileInput[] }>();
  const queryClient = useQueryClient();
  const failed = (reason: unknown) =>
    toastManager.add({ type: "error", title: errorText(reason) ?? "操作失败" });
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

  const title =
    copyTitle ?? `${board.title.slice(0, 180)} · ${latestWatermark?.slice(0, 7) ?? "最新"} 定稿`;
  /** Undo runs against the board as it is when clicked, however many edits came after the toast. */
  function restoreTiles(snapshot: TileInput[]): void {
    const latest = queryClient.getQueryData(boardQueryOptions(board.id).queryKey) ?? board;
    const live = new Set(latest.tiles.map((t) => t.id));
    const tiles = snapshot.map((t) =>
      t.kind !== "retain" && t.id && !live.has(t.id) ? { ...t, id: undefined } : t,
    );
    update.mutate(
      { id: board.id, patch: { revision: latest.revision, tiles } },
      { onError: failed },
    );
  }
  function saveTiles(tiles: TileInput[], onSaved?: () => void, clear = false): void {
    update.mutate(
      { id: board.id, patch: { revision: board.revision, tiles, clear_unavailable: clear } },
      {
        onSuccess: () => {
          onSaved?.();
          if (clear) return;
          toastManager.add({
            title: "已更新布局",
            type: "success",
            actionProps: { children: "撤销", onClick: () => restoreTiles(current) },
          });
        },
        onError: (reason) =>
          toastManager.add({ type: "error", title: errorText(reason) ?? "保存看板失败" }),
      },
    );
  }

  const ordered = readingOrder(board.tiles);
  const current = toTileInputs(ordered);
  const actions: TileActions = {
    onHeight: (tile, h) => saveTiles(placeTile(current, tile.id, { ...tile.layout, h })),
    onDrag: (tile, e, phase) => {
      const handle = e.currentTarget;
      if (phase === "start") {
        if (e.button === 0 && !update.isPending) handle.setPointerCapture(e.pointerId);
        return;
      }
      if (!handle.hasPointerCapture(e.pointerId)) return;
      if (phase === "move") {
        const cell = gridCell(handle, e);
        if (cell && (cell.x !== drop?.x || cell.y !== drop.y))
          setDrop({
            ...cell,
            id: tile.id,
            tiles: placeTile(current, tile.id, { ...tile.layout, ...cell }),
          });
        return;
      }
      handle.releasePointerCapture(e.pointerId);
      setDrop(undefined);
      const target = drop?.tiles.find((t) => t.id === tile.id)?.layout;
      if (
        phase === "end" &&
        drop &&
        target &&
        (target.x !== tile.layout.x || target.y !== tile.layout.y)
      )
        saveTiles(drop.tiles);
    },
    onResize: (tile, w) => saveTiles(placeTile(current, tile.id, { ...tile.layout, w })),
    onMove: (tile, direction) => saveTiles(shiftTile(current, tile.id, direction)),
    onRemove: (tile) => saveTiles(settleTiles(current.filter((input) => input.id !== tile.id))),
    onEditText: (tile) => setMarkdown({ tile }),
    onCompare: setComparing,
    onOpenInStudio: onOpenArtifactInStudio,
  };
  const preview = drop?.tiles.find((t) => t.id === drop.id)?.layout;
  const dropped = current.filter((t) => t.kind === "retain").length;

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
            <HeaderTextAction onClick={() => setArchiveOpen(true)}>
              <ArchiveIcon aria-hidden="true" />
              归档
            </HeaderTextAction>
          </>
        ) : null,
      [editable, board.preset],
    ),
  );

  return (
    <div
      className={
        "flex flex-col gap-4 bg-app-background p-3 lg:p-5 " +
        (present ? "fixed inset-0 z-40 overflow-y-auto" : "")
      }
    >
      {present ? (
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-medium">{board.title}</h1>
          <Button className="fixed top-3 right-4 z-10" onClick={() => setPresent(false)}>
            退出演示 · Esc
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="tertiary" size="xs" onClick={() => setPresent(true)}>
              演示模式
            </Button>
            <Button
              size="xs"
              variant="tertiary"
              onClick={() =>
                void copyText(window.location.href).then((copied) =>
                  toastManager.add(
                    copied
                      ? { type: "success", title: "分享链接已复制" }
                      : { type: "error", title: "无法写入剪贴板，请手动复制地址栏链接" },
                  ),
                )
              }
            >
              复制分享链接
            </Button>
            <Button
              size="xs"
              variant="tertiary"
              disabled={!!dropped || create.isPending}
              title={dropped ? "请先处理不可用视图" : undefined}
              onClick={() =>
                create.mutate(
                  {
                    title: `${board.title.slice(0, 190)} · 副本`,
                    description: board.description,
                    preset: board.preset,
                    visibility: "private",
                    tiles: current
                      .flatMap((t) => (t.kind === "retain" ? [] : [t]))
                      .map(({ id: _, ...t }) => t),
                  },
                  { onSuccess: (b) => onOpenBoard(b.id), onError: failed },
                )
              }
            >
              复制看板
            </Button>
          </div>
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
          {board.has_drift && editable && (
            <div className="flex flex-wrap items-center justify-between rounded-xl border border-trans-10 bg-surface-primary p-3 text-xs">
              <span>部分视图的口径或数据版本已更新</span>
              <Button size="xs" onClick={() => setUpgrading(true)}>
                一键升级全部漂移
              </Button>
            </div>
          )}
        </>
      )}
      <Dialog open={upgrading} onOpenChange={setUpgrading}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>升级漂移视图</DialogTitle>
            <DialogDescription>
              以下视图将升级到最新口径与数据版本；他人共享的视图会先复制为你的副本，原视图不受影响。
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {board.tiles.map((t) =>
              t.kind === "artifact" && t.available && t.has_drift ? (
                <p key={t.id}>
                  {t.artifact.title}
                  {t.artifact.owner === "shared" ? " · 复制后升级" : ""}
                </p>
              ) : null,
            )}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button
              loading={batch.isPending}
              onClick={() =>
                batch.mutate(board.id, {
                  onSuccess: (r) => {
                    setUpgrading(false);
                    toastManager.add(batchUpgradeToast(r));
                  },
                  onError: failed,
                })
              }
              variant="primary"
            >
              确认升级
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {board.description ? <p className="text-secondary text-xs">{board.description}</p> : null}
      {editable && dropped > 0 ? (
        <Alert variant="warning">
          <AlertTitle>有 {dropped} 张视图不可用，已保留位置。</AlertTitle>
          <Button
            size="xs"
            onClick={() =>
              saveTiles(settleTiles(current.filter((t) => t.kind !== "retain")), undefined, true)
            }
          >
            清理不可用视图
          </Button>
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
        <div
          data-board-grid
          className="grid shrink-0 grid-cols-1 gap-4 lg:auto-rows-[36px] lg:grid-cols-12"
        >
          {preview && (
            <div
              className="pointer-events-none z-10 rounded-xl border-2 border-dashed border-interactive-base bg-blue-weaker opacity-70"
              style={tileGridStyle(preview)}
            />
          )}
          {ordered.map((tile, index) => (
            <BoardTile
              actions={actions}
              boardId={board.id}
              canMoveNext={index < ordered.length - 1}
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
            settleTiles([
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
              : settleTiles([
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
      <ArchiveBoardDialog
        board={archiveOpen ? board : null}
        onArchived={onArchived}
        onClose={() => setArchiveOpen(false)}
      />
      <DriftCompareSheet
        boardId={board.id}
        canUpgrade={editable}
        onClose={() => setComparing(null)}
        tile={comparing}
      />
      <MonthPickerDialog
        label="观察月份"
        onOpenChange={setMonthOpen}
        onValueChange={(month) => setViewport({ ...viewport, month })}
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
          <DialogPanel className="grid gap-3 text-xs">
            <RadioGroup<"clone" | "in_place">
              onValueChange={(next) => setInPlace(next === "in_place")}
              value={inPlace ? "in_place" : "clone"}
            >
              <RadioField label="另存为定稿汇报副本（推荐）" value="clone" />
              {!inPlace && (
                <Input
                  aria-label="副本标题"
                  value={title}
                  maxLength={200}
                  onChange={(e) => setCopyTitle(e.target.value)}
                />
              )}
              <RadioField label="原地冻结当前看板 · 当前看板将停止自动更新" value="in_place" />
            </RadioGroup>
            <p className="text-secondary">按已保存的视图定稿，临时视口设置仅供预览。</p>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button
              loading={freeze.isPending || clone.isPending}
              disabled={!inPlace && !title.trim()}
              onClick={() =>
                !inPlace
                  ? clone.mutate(
                      { id: board.id, title },
                      {
                        onSuccess: (b) => {
                          setFreezeOpen(false);
                          toastManager.add({
                            type: "success",
                            title: "已另存为定稿汇报副本，原经营看板保持不变",
                          });
                          onOpenBoard(b.id);
                        },
                        onError: failed,
                      },
                    )
                  : freeze.mutate(board.id, {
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
      <SwitchField
        label="同比"
        checked={viewport.compare === "yoy"}
        onCheckedChange={(checked) =>
          onViewportChange({ ...viewport, compare: checked ? "yoy" : undefined })
        }
      />{" "}
      {showLatestPreview ? (
        <SwitchField
          checked={viewport.latest}
          label="预览最新数据"
          onCheckedChange={(latest) => onViewportChange({ ...viewport, latest })}
        />
      ) : null}
      {viewport.org || viewport.month || viewport.latest || viewport.compare ? (
        <Button onClick={() => onViewportChange(EMPTY_VIEWPORT)} size="xs" variant="tertiary">
          <XIcon aria-hidden="true" />
          重置
        </Button>
      ) : null}
    </div>
  );
}
