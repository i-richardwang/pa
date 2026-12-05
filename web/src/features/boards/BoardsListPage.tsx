import { LoadingMark } from "@pa/result-view";
import type { BoardDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ExternalLinkIcon,
  LayoutDashboardIcon,
  PlusIcon,
  StarIcon,
} from "lucide-react";
import { type FormEvent, type MouseEvent, type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  boardsQueryOptions,
  sessionQueryOptions,
  useArchiveBoardMutation,
  useCreateBoardMutation,
  useRestoreBoardMutation,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  DEFAULT_PAGE_SIZE,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Field,
  FieldError,
  FieldLabel,
  Form,
  Frame,
  HeaderTextAction,
  Input,
  ListControlBar,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  ListSegment,
  ListSegmentGroup,
  MenuItem,
  ResourceName,
  RowMenu,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SortableHead,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  toastManager,
  toastMutationFailure,
  toastWithUndo,
  useSetTitlebarActions,
  useTableSort,
} from "#/ui/index";
import type { BoardListTab } from "./board_filters";
import { canEditBoard } from "./tile_sizing";

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatUpdatedAt(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 16);
  return DATE_TIME_FORMATTER.format(parsed);
}

const BOARD_SORT: Record<
  "name" | "visibility" | "tiles" | "updated",
  (row: BoardDto) => string | number | null | undefined
> = {
  name: (row) => row.name,
  visibility: (row) => (row.visibility === "shared" ? "团队共享" : "仅自己"),
  tiles: (row) => row.tiles.length,
  updated: (row) => row.updated_at,
};

export type BoardsListPageProps = {
  tab: BoardListTab;
  onTabChange: (tab: BoardListTab) => void;
  onNavigateBoard: (boardId: string) => void;
};

export function BoardsListPage({
  tab,
  onTabChange,
  onNavigateBoard,
}: BoardsListPageProps): ReactElement {
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  const sessionQuery = useQuery(sessionQueryOptions);
  const principal = sessionQuery.data?.principal ?? null;
  const canCreate = Boolean(principal && principal.role !== "viewer");

  const boardsQuery = useQuery(boardsQueryOptions({ scope: tab }));
  const archiveBoard = useArchiveBoardMutation();
  const restoreBoard = useRestoreBoardMutation();

  const allBoards = boardsQuery.data;
  const loadError = errorText(boardsQuery.error);

  const filtered = useMemo(() => {
    const list = allBoards ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((board) => board.name.toLowerCase().includes(q));
  }, [allBoards, search]);

  const { rows: sortedRows, sort, toggle: toggleSort } = useTableSort(filtered, BOARD_SORT);
  const safeOffset = offset >= sortedRows.length ? 0 : offset;
  const pageRows = useMemo(
    () => sortedRows.slice(safeOffset, safeOffset + DEFAULT_PAGE_SIZE),
    [sortedRows, safeOffset],
  );

  useSetTitlebarActions(
    () =>
      canCreate ? (
        <HeaderTextAction onClick={() => setCreateOpen(true)}>
          <PlusIcon aria-hidden="true" />
          新建看板
        </HeaderTextAction>
      ) : null,
    [canCreate],
  );

  function handleTabSelect(next: BoardListTab): void {
    setOffset(0);
    onTabChange(next);
  }

  function handleSearchChange(next: string): void {
    setSearch(next);
    setOffset(0);
  }

  function handleBoardLinkClick(event: MouseEvent<HTMLAnchorElement>, boardId: string): void {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    onNavigateBoard(boardId);
  }

  async function handleArchive(row: BoardDto): Promise<void> {
    try {
      const archived = await archiveBoard.mutateAsync({
        id: row.id,
        if_revision: row.revision,
      });
      toastWithUndo({
        title: `已归档看板「${archived.name}」`,
        undo: () =>
          restoreBoard.mutateAsync({
            id: archived.id,
            if_revision: archived.revision,
          }),
      });
    } catch (reason) {
      toastMutationFailure("归档失败", reason);
    }
  }

  async function handleRestore(row: BoardDto): Promise<void> {
    try {
      const restored = await restoreBoard.mutateAsync({
        id: row.id,
        if_revision: row.revision,
      });
      toastWithUndo({
        title: `已恢复看板「${restored.name}」`,
        undo: () =>
          archiveBoard.mutateAsync({
            id: restored.id,
            if_revision: restored.revision,
          }),
      });
    } catch (reason) {
      toastMutationFailure("恢复失败", reason);
    }
  }

  return (
    <ListPageBody>
      <ListControlBar
        left={
          <ListSegmentGroup label="看板范围">
            <ListSegment onClick={() => handleTabSelect("all")} selected={tab === "all"}>
              全部看板
            </ListSegment>
            <ListSegment onClick={() => handleTabSelect("mine")} selected={tab === "mine"}>
              我创建的
            </ListSegment>
            <ListSegment onClick={() => handleTabSelect("archived")} selected={tab === "archived"}>
              已归档
            </ListSegment>
          </ListSegmentGroup>
        }
        right={
          <ListControlSearch
            aria-label="搜索看板"
            onValueChange={handleSearchChange}
            placeholder="搜索看板"
            value={search}
          />
        }
      />

      <ListScrollBody>
        {loadError ? (
          <Alert className="mb-4" variant="error">
            <AlertTitle>{loadError}</AlertTitle>
          </Alert>
        ) : null}

        {boardsQuery.isPending && !allBoards ? (
          <LoadingMark className="py-16" label="正在加载看板列表…" />
        ) : !allBoards || allBoards.length === 0 ? (
          <EmptyPanel
            action={
              tab !== "archived" && canCreate ? (
                <Button onClick={() => setCreateOpen(true)} variant="filled">
                  <PlusIcon aria-hidden="true" />
                  新建看板
                </Button>
              ) : undefined
            }
            description={
              tab === "archived"
                ? "归档后的看板会出现在这里，可随时恢复。"
                : "新建一个看板，将常用报告与说明整理在同一视图中。"
            }
            icon={<LayoutDashboardIcon aria-hidden="true" />}
            text={
              tab === "archived"
                ? "没有已归档的看板"
                : tab === "mine"
                  ? "还没有创建过看板"
                  : "还没有看板"
            }
          />
        ) : sortedRows.length === 0 ? (
          <EmptyPanel
            description="换个关键词试试。"
            icon={<LayoutDashboardIcon aria-hidden="true" />}
            text="没有匹配的看板"
          />
        ) : (
          <Frame>
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead
                    k="name"
                    label="名称"
                    onToggle={(k) => {
                      setOffset(0);
                      toggleSort(k);
                    }}
                    sort={sort}
                  />
                  <SortableHead
                    className="min-w-28"
                    k="visibility"
                    label="可见性"
                    onToggle={(k) => {
                      setOffset(0);
                      toggleSort(k);
                    }}
                    sort={sort}
                  />
                  <SortableHead
                    className="min-w-24"
                    k="tiles"
                    label="瓦片数"
                    onToggle={(k) => {
                      setOffset(0);
                      toggleSort(k);
                    }}
                    sort={sort}
                  />
                  <SortableHead
                    className="min-w-36"
                    k="updated"
                    label="更新时间"
                    onToggle={(k) => {
                      setOffset(0);
                      toggleSort(k);
                    }}
                    sort={sort}
                  />
                  <TableHead className="w-12 text-right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.map((row) => {
                  const editable = canEditBoard(row, principal);
                  const href = `/boards/${encodeURIComponent(row.id)}`;
                  return (
                    <TableRow key={row.id}>
                      <TableCell>
                        <div className="flex min-w-0 items-center gap-2">
                          <ResourceName
                            href={href}
                            onClick={(event) => handleBoardLinkClick(event, row.id)}
                          >
                            {row.name}
                          </ResourceName>
                          {row.is_official ? (
                            <Badge variant="default">
                              <StarIcon aria-hidden="true" />
                              官方推荐
                            </Badge>
                          ) : null}
                          {row.archived_at ? <Badge variant="warning">已归档</Badge> : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-pa-muted">
                        {row.visibility === "shared" ? "团队共享" : "仅自己"}
                      </TableCell>
                      <TableCell className="text-pa-muted tabular-nums">
                        {row.tiles.length}
                      </TableCell>
                      <TableCell className="text-pa-muted tabular-nums">
                        {formatUpdatedAt(row.updated_at)}
                      </TableCell>
                      <TableCell className="relative p-2 text-right">
                        <RowMenu label="看板操作">
                          <MenuItem onClick={() => onNavigateBoard(row.id)}>
                            <ExternalLinkIcon aria-hidden="true" />
                            打开看板
                          </MenuItem>
                          {editable ? (
                            row.archived_at ? (
                              <MenuItem onClick={() => void handleRestore(row)}>
                                <ArchiveRestoreIcon aria-hidden="true" />
                                恢复看板
                              </MenuItem>
                            ) : (
                              <MenuItem onClick={() => void handleArchive(row)}>
                                <ArchiveIcon aria-hidden="true" />
                                归档看板
                              </MenuItem>
                            )
                          ) : null}
                        </RowMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {sortedRows.length > DEFAULT_PAGE_SIZE ? (
              <TablePager
                offset={safeOffset}
                onOffset={setOffset}
                pageSize={DEFAULT_PAGE_SIZE}
                total={sortedRows.length}
              />
            ) : null}
          </Frame>
        )}
      </ListScrollBody>

      <CreateBoardDialog
        onCreated={(created) => {
          setCreateOpen(false);
          toastManager.add({ type: "success", title: `已创建看板「${created.name}」` });
          onNavigateBoard(created.id);
        }}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />
    </ListPageBody>
  );
}

function CreateBoardDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (board: BoardDto) => void;
}): ReactElement {
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<"private" | "shared">("private");
  const createBoard = useCreateBoardMutation();
  const formError = errorText(createBoard.error);

  function reset(): void {
    setName("");
    setVisibility("private");
    createBoard.reset();
  }

  function handleOpenChange(next: boolean): void {
    if (!next) reset();
    onOpenChange(next);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || createBoard.isPending) return;
    try {
      const created = await createBoard.mutateAsync({
        name: trimmed,
        visibility,
      });
      reset();
      onCreated(created);
    } catch {
      // Surfaced via createBoard.error.
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>新建看板</DialogTitle>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="grid gap-4">
            <Field>
              <FieldLabel htmlFor="create-board-name">名称</FieldLabel>
              <Input
                autoFocus
                id="create-board-name"
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
                placeholder="如：组织效能月度看板"
                required
                value={name}
              />
            </Field>

            <Select
              items={[
                { label: "仅自己可见", value: "private" },
                { label: "共享给团队", value: "shared" },
              ]}
              onValueChange={(value) => {
                if (value === "private" || value === "shared") {
                  setVisibility(value);
                }
              }}
              value={visibility}
            >
              <SelectTrigger label="可见范围">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="private">仅自己可见</SelectItem>
                <SelectItem value="shared">共享给团队</SelectItem>
              </SelectPopup>
            </Select>

            {formError ? (
              <Field>
                <FieldError match>{formError}</FieldError>
              </Field>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="subtle" />}>取消</DialogClose>
            <Button
              disabled={name.trim().length === 0}
              loading={createBoard.isPending}
              type="submit"
              variant="filled"
            >
              创建
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}
