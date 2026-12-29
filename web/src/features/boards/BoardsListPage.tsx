import type { BoardSummary } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import {
  LayoutDashboardIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  SlidersHorizontalIcon,
  ListFilterIcon,
  ArrowDownUpIcon,
} from "lucide-react";
import { type ReactElement, useEffect, useMemo, useRef, useLayoutEffect, useState } from "react";
import { useOpenCopilot } from "#/shared/agent/copilot_context";
import { boardsQueryOptions } from "#/queries";
import { BOARD_LAYOUT_OPTIONS } from "#/shared/labels";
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
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuChoice,
  PopupSection,
  TablePager,
  useSetTitlebarActions,
  useSetTitlebarTabs,
  CardSkeleton,
  Empty,
  IconButton,
  MenuRadioGroup,
  Segmented,
  Skeleton,
} from "#/ui/index";
import { ArchiveBoardDialog } from "./ArchiveBoardDialog";
import { BoardCover } from "./BoardCover";
import { CreateBoardDialog } from "./BoardFormDialogs";
import {
  type BoardLayoutFilter,
  type BoardScope,
  filterBoards,
  SCOPE_OPTIONS,
} from "./board_model";

const LAYOUT_FILTER_OPTIONS: ReadonlyArray<{ value: BoardLayoutFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  ...BOARD_LAYOUT_OPTIONS,
];

type BoardSortKey = "updated" | "title" | "tiles";
export interface BoardListPosition {
  scope: BoardScope;
  search: string;
  layout: BoardLayoutFilter;
  driftOnly: boolean;
  sortBy: BoardSortKey;
  offset: number;
  top: number;
  boardId: string;
}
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
  position,
}: {
  create?: boolean;
  scope: BoardScope;
  onScopeChange: (scope: BoardScope) => void;
  onNavigateBoard: (boardId: string, position?: BoardListPosition) => void;
  position?: BoardListPosition;
}): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const openCopilot = useOpenCopilot();
  const restore = useRef(position?.scope === scope ? position : undefined);
  const [searchInput, setSearchInput] = useState(restore.current?.search ?? "");
  const search = searchInput.trim();
  const [layout, setLayout] = useState<BoardLayoutFilter>(restore.current?.layout ?? "all");
  const [driftOnly, setDriftOnly] = useState(restore.current?.driftOnly ?? false);
  const [sortBy, setSortBy] = useState<BoardSortKey>(restore.current?.sortBy ?? "updated");
  const [offset, setOffset] = useState(restore.current?.offset ?? 0);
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
    () => filterBoards(boards ?? [], layout, search),
    [boards, layout, search],
  );
  const drifted = useMemo(() => matching.filter((board) => board.has_drift), [matching]);
  const rows = useMemo(
    () => sortBoards(driftOnly ? drifted : matching, sortBy),
    [matching, drifted, driftOnly, sortBy],
  );
  const narrowed = layout !== "all" || driftOnly;
  const filtered = search !== "" || narrowed;
  /** Nobody has made a board yet: there is nothing to filter or search. */
  const blank = boards?.length === 0 && !filtered && scope === "all";
  const filters = [
    layout !== "all" && LAYOUT_FILTER_OPTIONS.find((item) => item.value === layout)?.label,
    sortBy !== "updated" && SORT_OPTIONS.find((item) => item.value === sortBy)?.label,
  ]
    .filter(Boolean)
    .join(" · ");
  const safeOffset = offset >= rows.length ? 0 : offset;

  const body = () => host.current?.querySelector<HTMLElement>('[data-slot="list-scroll-body"]');
  useLayoutEffect(() => {
    if (!boards || !restore.current) return;
    const { top, boardId } = restore.current;
    restore.current = undefined;
    const node = host.current?.querySelector<HTMLElement>('[data-slot="list-scroll-body"]');
    if (!node) return;
    const frame = requestAnimationFrame(() => {
      node.scrollTop = top;
      if (document.activeElement !== document.body) return;
      const link = node.querySelector<HTMLElement>(
        `a[href="/boards/${encodeURIComponent(boardId)}"]`,
      );
      link?.focus({ preventScroll: true });
      link?.scrollIntoView?.({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [boards]);
  useSetTitlebarTabs(
    useMemo(
      () =>
        blank ? null : (
          <Segmented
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
            variant="ghost"
            aria-label="新建看板或报告"
            title="新建看板或报告"
          >
            新建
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

  function openBoard(boardId: string) {
    onNavigateBoard(boardId, {
      scope,
      search: searchInput,
      layout,
      driftOnly,
      sortBy,
      offset: safeOffset,
      top: body()?.scrollTop ?? 0,
      boardId,
    });
  }
  function showAll(): void {
    setSearchInput("");
    setLayout("all");
    setDriftOnly(false);
    setOffset(0);
  }

  return (
    <div ref={host} className="flex min-h-0 flex-1 gap-1.5" data-slot="board-library">
      <ListPageBody className="min-w-0">
        {boards?.length === 0 && !filtered ? null : (
          <ListControlBar
            left={
              <>
                <ListToolGroup variant="quiet" label="看板筛选与排序">
                  <ListControlCategory
                    aria-label="看板类型"
                    onValueChange={refilter(setLayout)}
                    options={LAYOUT_FILTER_OPTIONS}
                    value={layout}
                  />
                  <ListControlCategory
                    aria-label="排序"
                    onValueChange={refilter(setSortBy)}
                    options={SORT_OPTIONS}
                    value={sortBy}
                  />
                </ListToolGroup>
                {boards?.some((board) => board.has_drift) || driftOnly ? (
                  <Button
                    size="xs"
                    variant={driftOnly ? "secondary" : "tertiary"}
                    onClick={() => refilter(setDriftOnly)(!driftOnly)}
                    aria-pressed={driftOnly}
                  >
                    有更新
                    <span className="ml-1 text-tertiary tabular-nums">{drifted.length}</span>
                  </Button>
                ) : null}
              </>
            }
            right={
              <>
                <ListControlSearch
                  searching={boardsQuery.isPending}
                  aria-label="搜索看板"
                  onValueChange={refilter(setSearchInput)}
                  placeholder="搜索看板或报告"
                  value={searchInput}
                />
                <div data-slot="compact-library-tools">
                  <Menu>
                    <MenuTrigger
                      render={
                        filters ? (
                          <Button
                            size="xs"
                            variant="secondary"
                            icon={<SlidersHorizontalIcon />}
                            aria-label={`看板筛选与排序，${filters}`}
                          >
                            {filters}
                          </Button>
                        ) : (
                          <IconButton label="看板筛选与排序" icon={<SlidersHorizontalIcon />} />
                        )
                      }
                    />
                    <MenuPopup align="end" aria-label="看板筛选与排序">
                      <PopupSection label="看板类型">
                        <MenuRadioGroup
                          aria-label="看板类型"
                          value={layout}
                          onValueChange={refilter(setLayout)}
                        >
                          {LAYOUT_FILTER_OPTIONS.map((item) => (
                            <MenuChoice
                              key={item.value}
                              value={item.value}
                              icon={<ListFilterIcon />}
                            >
                              {item.label}
                            </MenuChoice>
                          ))}
                        </MenuRadioGroup>
                      </PopupSection>
                      <PopupSection label="排序">
                        <MenuRadioGroup
                          aria-label="排序"
                          value={sortBy}
                          onValueChange={refilter(setSortBy)}
                        >
                          {SORT_OPTIONS.map((item) => (
                            <MenuChoice
                              key={item.value}
                              value={item.value}
                              icon={<ArrowDownUpIcon />}
                            >
                              {item.label}
                            </MenuChoice>
                          ))}
                        </MenuRadioGroup>
                      </PopupSection>
                    </MenuPopup>
                  </Menu>
                </div>
              </>
            }
          />
        )}

        <ListScrollBody
          className="-mx-2 mt-0 px-2 pt-4"
          resetKey={JSON.stringify([scope, search, layout, driftOnly, sortBy])}
        >
          {boardsQuery.error ? (
            <LoadFailure error={boardsQuery.error} retry={() => void boardsQuery.refetch()} />
          ) : !boards ? (
            <CardGrid aria-busy="true" aria-label="正在加载看板">
              {[1, 2, 3].map((key) => (
                <CardSkeleton key={key}>
                  <Skeleton className="aspect-[2/1] max-h-52 min-h-36 w-full" />
                  <Skeleton className="h-10 w-2/3" />
                </CardSkeleton>
              ))}
            </CardGrid>
          ) : rows.length === 0 ? (
            <Empty
              className="h-full"
              description={blank ? "把视图和文字放在一起，跟踪变化或留存定稿。" : undefined}
              icon={filtered ? <SearchIcon /> : <LayoutDashboardIcon />}
              title={filtered ? "没有匹配的看板" : EMPTY_TEXT[scope]}
            >
              {filtered ? (
                <ListReset onReset={showAll} searched={Boolean(search)} filtered={narrowed} />
              ) : blank ? (
                <div className="flex flex-wrap justify-center gap-2">
                  {openCopilot && (
                    <Button onClick={openCopilot} variant="primary">
                      <SparklesIcon aria-hidden="true" />
                      打开 AI 助手
                    </Button>
                  )}
                  <Button
                    onClick={() => setCreateOpen(true)}
                    variant={openCopilot ? "secondary" : "primary"}
                    aria-label="新建看板或报告"
                  >
                    <PlusIcon aria-hidden="true" />
                    {openCopilot ? "从空白开始" : "新建看板或报告"}
                  </Button>
                </div>
              ) : (
                <Button onClick={() => onScopeChange("all")}>查看全部看板</Button>
              )}
            </Empty>
          ) : (
            <>
              <CardGrid aria-label="看板列表">
                {rows.slice(safeOffset, safeOffset + DEFAULT_PAGE_SIZE).map((board) => (
                  <BoardCover
                    board={board}
                    key={board.id}
                    onArchive={() => setArchiving(board)}
                    onOpen={() => openBoard(board.id)}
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
            openBoard(board.id);
          }}
          onOpenChange={setCreateOpen}
          open={createOpen}
        />
      </ListPageBody>
    </div>
  );
}
