import type { BoardSummary } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, FileCheckIcon, LayoutDashboardIcon, PlusIcon } from "lucide-react";
import { type MouseEvent, type ReactElement, useEffect, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { boardsQueryOptions } from "#/queries";
import { PRESET_LABELS } from "#/shared/labels";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Badge,
  Button,
  DEFAULT_PAGE_SIZE,
  EmptyPanel,
  HeaderTextAction,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  ListSegment,
  ListSegmentGroup,
  MenuItem,
  RowMenu,
  RowTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  TimeText,
  toastManager,
  useSetTitlebarActions,
} from "#/ui/index";
import { ArchiveBoardDialog } from "./ArchiveBoardDialog";
import { CreateBoardDialog } from "./BoardFormDialogs";
import {
  type BoardPresetFilter,
  type BoardScope,
  filterBoards,
  SCOPE_OPTIONS,
} from "./board_model";

const SEARCH_DEBOUNCE_MS = 250;
const PRESET_FILTER_OPTIONS: ReadonlyArray<{ value: BoardPresetFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "dashboard", label: PRESET_LABELS.dashboard },
  { value: "report", label: PRESET_LABELS.report },
];

type BoardSortKey = "updated" | "title" | "tiles";
const SORT_OPTIONS: ReadonlyArray<{ value: BoardSortKey; label: string }> = [
  { value: "updated", label: "最近更新" },
  { value: "title", label: "名称" },
  { value: "tiles", label: "视图数量" },
];

function sortBoards(boards: readonly BoardSummary[], sortBy: BoardSortKey): BoardSummary[] {
  return [...boards].sort((a, b) => {
    if (sortBy === "title") return a.title.localeCompare(b.title, "zh-CN");
    if (sortBy === "tiles") return b.tile_count - a.tile_count;
    return b.updated_at.localeCompare(a.updated_at);
  });
}

const EMPTY_TEXT: Record<BoardScope, string> = {
  all: "还没有看板",
  mine: "还没有自己的看板",
  shared: "还没有团队共享的看板",
};

// 名称列占满剩余宽度，其余列随列表自身的宽度出现；放不下时并入名称下的一行，表头也随之省去。
const WIDE_COLUMN = "hidden min-w-32 @2xl:table-cell";

function audienceOf(board: BoardSummary): string {
  if (board.owner === "shared") return "他人共享";
  return board.visibility === "shared" ? "团队共享" : "仅自己";
}

export function BoardsListPage({
  create,
  scope,
  onScopeChange,
  onNavigateBoard,
}: {
  create?: boolean;
  scope: BoardScope;
  onScopeChange: (scope: BoardScope) => void;
  onNavigateBoard: (boardId: string) => void;
}): ReactElement {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [preset, setPreset] = useState<BoardPresetFilter>("all");
  const [driftOnly, setDriftOnly] = useState(false);
  const [sortBy, setSortBy] = useState<BoardSortKey>("updated");
  const [offset, setOffset] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [archiving, setArchiving] = useState<BoardSummary | null>(null);
  useEffect(() => {
    if (create) {
      setCreateOpen(true);
      onScopeChange(scope);
    }
  }, [create, onScopeChange, scope]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const boardsQuery = useQuery(boardsQueryOptions({ scope, ...(search ? { search } : {}) }));
  const boards = boardsQuery.data;
  const driftCount = useMemo(() => boards?.filter((b) => b.has_drift).length ?? 0, [boards]);
  const rows = useMemo(
    () => sortBoards(filterBoards(boards ?? [], preset, driftOnly), sortBy),
    [boards, preset, driftOnly, sortBy],
  );
  const narrowed = preset !== "all" || driftOnly;
  const filtered = search !== "" || narrowed;
  /** Nobody has made a board yet: there is nothing to filter or search. */
  const blank = boards?.length === 0 && !filtered && scope === "all";
  const safeOffset = offset >= rows.length ? 0 : offset;

  useSetTitlebarActions(
    useMemo(
      () => (
        <HeaderTextAction onClick={() => setCreateOpen(true)}>
          <PlusIcon aria-hidden="true" />
          新建看板
        </HeaderTextAction>
      ),
      [],
    ),
  );

  /** Every filter starts its results from the first page. */
  function refilter<T>(apply: (value: T) => void): (value: T) => void {
    return (value) => {
      setOffset(0);
      apply(value);
    };
  }

  function showAll(): void {
    setSearchInput("");
    setSearch("");
    setPreset("all");
    setDriftOnly(false);
    setOffset(0);
  }

  return (
    <ListPageBody>
      {blank ? null : (
        <ListControlBar
          left={
            <>
              <ListSegmentGroup label="看板范围">
                {SCOPE_OPTIONS.map((option) => (
                  <ListSegment
                    key={option.value}
                    onClick={() => refilter(onScopeChange)(option.value)}
                    selected={scope === option.value}
                  >
                    {option.label}
                  </ListSegment>
                ))}
              </ListSegmentGroup>
              <ListControlCategory
                aria-label="看板类型"
                onValueChange={refilter(setPreset)}
                options={PRESET_FILTER_OPTIONS}
                value={preset}
              />
              {driftCount > 0 || driftOnly ? (
                <ListSegment
                  onClick={() => refilter(setDriftOnly)(!driftOnly)}
                  selected={driftOnly}
                >
                  有更新
                  <span className="ml-1 text-tertiary tabular-nums">{driftCount}</span>
                </ListSegment>
              ) : null}
            </>
          }
          right={
            <>
              <ListControlCategory
                aria-label="排序"
                onValueChange={refilter(setSortBy)}
                options={SORT_OPTIONS}
                value={sortBy}
              />
              <ListControlSearch
                aria-label="搜索看板"
                onValueChange={setSearchInput}
                value={searchInput}
              />
            </>
          }
        />
      )}

      <ListScrollBody>
        {boardsQuery.error ? (
          <div className="mb-4">
            <LoadFailure error={boardsQuery.error} retry={() => void boardsQuery.refetch()} />
          </div>
        ) : null}
        {!boards ? (
          boardsQuery.isPending ? (
            <LoadingMark className="py-16" />
          ) : null
        ) : rows.length === 0 ? (
          <EmptyPanel
            action={
              filtered ? (
                <Button onClick={showAll}>
                  {!search ? "查看全部" : narrowed ? "清除搜索和筛选" : "清空搜索"}
                </Button>
              ) : (
                <Button onClick={() => setCreateOpen(true)} variant="primary">
                  <PlusIcon aria-hidden="true" />
                  新建看板
                </Button>
              )
            }
            icon={<LayoutDashboardIcon aria-hidden="true" />}
            text={filtered ? "没有匹配的看板" : EMPTY_TEXT[scope]}
          />
        ) : (
          <div className="@container">
            <Table>
              <TableHeader className="hidden @2xl:table-header-group">
                <TableRow>
                  <TableHead>名称</TableHead>
                  <TableHead className={WIDE_COLUMN}>类型</TableHead>
                  <TableHead className={WIDE_COLUMN}>谁能看</TableHead>
                  <TableHead className={WIDE_COLUMN}>更新时间</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.slice(safeOffset, safeOffset + DEFAULT_PAGE_SIZE).map((board) => (
                  <BoardRow
                    board={board}
                    key={board.id}
                    onArchive={() => setArchiving(board)}
                    onOpen={() => onNavigateBoard(board.id)}
                  />
                ))}
              </TableBody>
            </Table>
            <TablePager offset={safeOffset} onOffset={setOffset} total={rows.length} />
          </div>
        )}
      </ListScrollBody>

      <ArchiveBoardDialog board={archiving} onClose={() => setArchiving(null)} />
      <CreateBoardDialog
        onCreated={(board) => {
          setCreateOpen(false);
          toastManager.add({ type: "success", title: `已创建看板「${board.title}」` });
          onNavigateBoard(board.id);
        }}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />
    </ListPageBody>
  );
}

function BoardRow({
  board,
  onOpen,
  onArchive,
}: {
  board: BoardSummary;
  onOpen: () => void;
  onArchive: () => void;
}): ReactElement {
  const description = board.description?.trim();
  function open(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen();
  }
  return (
    <TableRow>
      <TableCell className="w-full max-w-0">
        <div className="flex items-center gap-2">
          <RowTitle
            description={
              <>
                <span className="@2xl:hidden">
                  {PRESET_LABELS[board.preset]} · {audienceOf(board)} ·{" "}
                  <TimeText value={board.updated_at} />
                </span>
                <span className="hidden @2xl:inline" title={description}>
                  {description}
                </span>
              </>
            }
            icon={board.preset === "report" ? <FileCheckIcon /> : <LayoutDashboardIcon />}
            title={
              // The link covers its whole row; the row's menu sits above it.
              <a
                className="outline-none after:absolute after:inset-0 focus-visible:after:ring-[1.5px] focus-visible:after:ring-interactive-base focus-visible:after:ring-inset"
                href={`/boards/${encodeURIComponent(board.id)}`}
                onClick={open}
                title={board.title}
              >
                {board.title}
              </a>
            }
          />
          {board.has_drift ? <Badge variant="warning">有更新</Badge> : null}
        </div>
      </TableCell>
      <TableCell className={cn("text-secondary", WIDE_COLUMN)}>
        {PRESET_LABELS[board.preset]}
      </TableCell>
      <TableCell className={cn("text-secondary", WIDE_COLUMN)}>{audienceOf(board)}</TableCell>
      <TableCell className={cn("text-secondary tabular-nums", WIDE_COLUMN)}>
        <TimeText value={board.updated_at} />
      </TableCell>
      <TableCell className="py-0">
        {board.owner === "self" ? (
          <div className="relative z-10">
            <RowMenu label={`看板操作：${board.title}`}>
              <MenuItem onClick={onArchive}>
                <ArchiveIcon aria-hidden="true" />
                归档
              </MenuItem>
            </RowMenu>
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
