import type { BoardSummary } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { LayoutDashboardIcon, PlusIcon, SearchIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { boardsQueryOptions } from "#/queries";
import { PRESET_LABELS } from "#/shared/labels";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Button,
  DEFAULT_PAGE_SIZE,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  ListSegment,
  ListSegmentGroup,
  Magpie,
  TablePager,
  toastManager,
  useSetTitlebarActions,
} from "#/ui/index";
import { ArchiveBoardDialog } from "./ArchiveBoardDialog";
import { BoardCover } from "./BoardCover";
import { CreateBoardDialog } from "./BoardFormDialogs";
import {
  type BoardPresetFilter,
  type BoardScope,
  filterBoards,
  SCOPE_OPTIONS,
} from "./board_model";

const PRESET_FILTER_OPTIONS: ReadonlyArray<{ value: BoardPresetFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "dashboard", label: PRESET_LABELS.dashboard },
  { value: "report", label: PRESET_LABELS.report },
];

type BoardSortKey = "updated" | "title" | "tiles";
const SORT_OPTIONS: ReadonlyArray<{ value: BoardSortKey; label: string }> = [
  { value: "updated", label: "最近更新" },
  { value: "title", label: "名称" },
  { value: "tiles", label: "内容数量" },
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

const COVER_GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] gap-5";
const SHORT_GRID = "grid grid-cols-1 gap-5 @2xl/page:grid-cols-2";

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
  const search = searchInput.trim();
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

  const boardsQuery = useQuery(boardsQueryOptions({ scope }));
  const boards = boardsQuery.data;
  // Every board in the scope is already here. Search and sort that same set together.
  const matching = useMemo(
    () => filterBoards(boards ?? [], preset, search),
    [boards, preset, search],
  );
  const drifted = useMemo(() => matching.filter((board) => board.has_drift), [matching]);
  const rows = useMemo(
    () => sortBoards(driftOnly ? drifted : matching, sortBy),
    [matching, drifted, driftOnly, sortBy],
  );
  const narrowed = preset !== "all" || driftOnly;
  const filtered = search !== "" || narrowed;
  /** Nobody has made a board yet: there is nothing to filter or search. */
  const blank = boards?.length === 0 && !filtered && scope === "all";
  const safeOffset = offset >= rows.length ? 0 : offset;

  useSetTitlebarActions(
    useMemo(
      () =>
        blank ? null : (
          <Button onClick={() => setCreateOpen(true)} variant="primary">
            <PlusIcon aria-hidden="true" />
            新建看板
          </Button>
        ),
      [blank],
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
              {boards?.some((board) => board.has_drift) || driftOnly ? (
                <ListSegment
                  onClick={() => refilter(setDriftOnly)(!driftOnly)}
                  selected={driftOnly}
                >
                  有更新
                  <span className="ml-1 text-tertiary tabular-nums">{drifted.length}</span>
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
                onValueChange={refilter(setSearchInput)}
                placeholder="搜索看板名称"
                value={searchInput}
              />
            </>
          }
        />
      )}

      <ListScrollBody
        className="-mx-2 px-2 pt-5"
        key={JSON.stringify([scope, search, preset, driftOnly, sortBy])}
      >
        {boardsQuery.error ? (
          <LoadFailure error={boardsQuery.error} retry={() => void boardsQuery.refetch()} />
        ) : !boards ? (
          <ul aria-busy="true" aria-label="正在加载看板" className={SHORT_GRID}>
            {[1, 2].map((key) => (
              <Magpie.CardSkeleton key={key}>
                <Magpie.Skeleton className="aspect-[2.5] h-auto max-h-56 min-h-36 w-full" />
                <Magpie.Skeleton className="h-11 w-1/2" />
              </Magpie.CardSkeleton>
            ))}
          </ul>
        ) : rows.length === 0 ? (
          <Magpie.Empty
            className="h-full"
            description={blank ? "把视图和文字放在一起，跟踪变化或留存定稿。" : undefined}
            icon={filtered ? <SearchIcon /> : <LayoutDashboardIcon />}
            title={filtered ? "没有匹配的看板" : EMPTY_TEXT[scope]}
          >
            {filtered ? (
              <Button onClick={showAll}>
                {!search ? "清除筛选" : narrowed ? "清除搜索和筛选" : "清空搜索"}
              </Button>
            ) : blank ? (
              <Button onClick={() => setCreateOpen(true)} variant="primary">
                <PlusIcon aria-hidden="true" />
                新建看板
              </Button>
            ) : (
              <Button onClick={() => onScopeChange("all")}>查看全部看板</Button>
            )}
          </Magpie.Empty>
        ) : (
          <>
            <ul aria-label="看板列表" className={boards.length <= 2 ? SHORT_GRID : COVER_GRID}>
              {rows.slice(safeOffset, safeOffset + DEFAULT_PAGE_SIZE).map((board) => (
                <BoardCover
                  board={board}
                  key={board.id}
                  onArchive={() => setArchiving(board)}
                  onOpen={() => onNavigateBoard(board.id)}
                />
              ))}
            </ul>
            <TablePager offset={safeOffset} onOffset={setOffset} total={rows.length} />
          </>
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
