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
  HeaderTextAction,
  CardGrid,
  ListControlBar,
  ListControlCategory,
  ListToolGroup,
  ListControlSearch,
  ListReset,
  ListPageBody,
  ListScrollBody,
  Magpie,
  TablePager,
  toastManager,
  useSetTitlebarActions,
  useSetTitlebarTabs,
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

  useSetTitlebarTabs(
    useMemo(
      () =>
        blank ? null : (
          <Magpie.Segmented
            aria-label="看板范围"
            className="@md/page:self-center"
            size="md"
            value={scope}
            onValueChange={(next) => {
              setOffset(0);
              onScopeChange(next);
            }}
            options={SCOPE_OPTIONS}
          />
        ),
      [blank, scope, onScopeChange],
    ),
  );

  useSetTitlebarActions(
    useMemo(
      () =>
        blank ? null : (
          <HeaderTextAction
            icon={<PlusIcon />}
            onClick={() => setCreateOpen(true)}
            variant="primary"
          >
            新建看板
          </HeaderTextAction>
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
              <ListToolGroup label="看板筛选与排序">
                <ListControlCategory
                  aria-label="看板类型"
                  onValueChange={refilter(setPreset)}
                  options={PRESET_FILTER_OPTIONS}
                  value={preset}
                />
                <ListControlCategory
                  aria-label="排序"
                  onValueChange={refilter(setSortBy)}
                  options={SORT_OPTIONS}
                  value={sortBy}
                />
              </ListToolGroup>
              {boards?.some((board) => board.has_drift) || driftOnly ? (
                <Magpie.Button
                  size="sm"
                  variant={driftOnly ? "secondary" : "ghost"}
                  onClick={() => refilter(setDriftOnly)(!driftOnly)}
                  aria-pressed={driftOnly}
                >
                  有更新
                  <span className="ml-1 text-tertiary tabular-nums">{drifted.length}</span>
                </Magpie.Button>
              ) : null}
            </>
          }
          right={
            <ListControlSearch
              searching={boardsQuery.isPending}
              aria-label="搜索看板"
              onValueChange={refilter(setSearchInput)}
              placeholder="搜索看板名称"
              value={searchInput}
            />
          }
        />
      )}

      <ListScrollBody
        className="-mx-2 mt-0 px-2 pt-4"
        resetKey={JSON.stringify([scope, search, preset, driftOnly, sortBy])}
      >
        {boardsQuery.error ? (
          <LoadFailure error={boardsQuery.error} retry={() => void boardsQuery.refetch()} />
        ) : !boards ? (
          <CardGrid aria-busy="true" aria-label="正在加载看板">
            {[1, 2, 3].map((key) => (
              <Magpie.CardSkeleton key={key}>
                <Magpie.Skeleton className="aspect-[2/1] max-h-52 min-h-36 w-full" />
                <Magpie.Skeleton className="h-10 w-2/3" />
              </Magpie.CardSkeleton>
            ))}
          </CardGrid>
        ) : rows.length === 0 ? (
          <Magpie.Empty
            className="h-full"
            description={blank ? "把视图和文字放在一起，跟踪变化或留存定稿。" : undefined}
            icon={filtered ? <SearchIcon /> : <LayoutDashboardIcon />}
            title={filtered ? "没有匹配的看板" : EMPTY_TEXT[scope]}
          >
            {filtered ? (
              <ListReset onReset={showAll} searched={Boolean(search)} filtered={narrowed} />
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
            <CardGrid aria-label="看板列表">
              {rows.slice(safeOffset, safeOffset + DEFAULT_PAGE_SIZE).map((board) => (
                <BoardCover
                  board={board}
                  key={board.id}
                  onArchive={() => setArchiving(board)}
                  onOpen={() => onNavigateBoard(board.id)}
                />
              ))}
            </CardGrid>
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
