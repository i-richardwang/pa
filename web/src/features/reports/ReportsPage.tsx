import { chartTitles, LoadingMark } from "@pa/result-view";
import type { CatalogDto, PrincipalDto, QueryRunListItemDto, ReportDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BookmarkPlusIcon,
  ChartBarIcon,
  ExternalLinkIcon,
  HistoryIcon,
  PlusIcon,
  SaveIcon,
  StarIcon,
} from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import {
  buildQuerySummaryTitle,
  canAuthorAssets,
  canEditAsset,
  formatTimeSummary,
  VISIBILITY_LABELS,
} from "#/features/explore";
import { getErrorMessage } from "#/lib/errors";
import {
  catalogQueryOptions,
  queryRunsQueryOptions,
  reportsQueryOptions,
  sessionQueryOptions,
  useArchiveReportMutation,
  useRestoreReportMutation,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  DaysRangeChips,
  EmptyPanel,
  HeaderTextAction,
  ListCategoryPill,
  ListControlBar,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  ListSegment,
  ListSegmentGroup,
  MenuItem,
  ResourceName,
  RowMenu,
  SHELL_PATHS,
  SortableHead,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  toastMutationFailure,
  toastWithUndo,
  useSetTitlebarActions,
  useTableSort,
} from "#/ui/index";
import { AddToBoardDialog } from "./AddToBoardDialog";
import { SaveReportDialog } from "./SaveReportDialog";

export type ReportsTab = "all" | "mine" | "history" | "archived";

const TABS: ReadonlyArray<{ value: ReportsTab; label: string }> = [
  { value: "all", label: "全部可见" },
  { value: "mine", label: "我创建的" },
  { value: "history", label: "查询记录" },
  { value: "archived", label: "已归档" },
];

const PAGE_SIZE = 20;

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return DATE_TIME_FORMATTER.format(parsed);
}

function isoDateDaysAgo(days: number): string {
  const date = new Date(Date.now() - days * 86_400_000);
  return date.toISOString().slice(0, 10);
}

const REPORT_SORT_ACCESSORS: Record<
  "name" | "type" | "updated",
  (row: ReportDto) => string | number | null | undefined
> = {
  name: (row) => row.name,
  type: (row) => chartTitles[row.presentation.type],
  updated: (row) => row.updated_at,
};

export function ReportsPage({
  tab,
  onTabChange,
}: {
  tab: ReportsTab;
  onTabChange: (next: ReportsTab) => void;
}): React.ReactElement {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [days, setDays] = useState(30);
  const pageKey = `${tab}:${search}:${days}`;
  const [pageState, setPageState] = useState<{ key: string; offset: number }>({
    key: pageKey,
    offset: 0,
  });
  const offset = pageState.key === pageKey ? pageState.offset : 0;
  const setOffset = (next: number) => setPageState({ key: pageKey, offset: next });

  const sessionQuery = useQuery(sessionQueryOptions);
  const catalogQuery = useQuery(catalogQueryOptions);
  const principal = sessionQuery.data?.principal;

  useSetTitlebarActions(
    () => (
      <HeaderTextAction
        onClick={() => {
          void router.navigate({ href: SHELL_PATHS.explore });
        }}
      >
        <PlusIcon aria-hidden="true" />
        新建探索
      </HeaderTextAction>
    ),
    [router],
  );

  return (
    <ListPageBody>
      <ListControlBar
        left={
          <ListSegmentGroup label="报告视图">
            {TABS.map((item) => (
              <ListSegment
                key={item.value}
                onClick={() => onTabChange(item.value)}
                selected={tab === item.value}
              >
                {item.label}
              </ListSegment>
            ))}
          </ListSegmentGroup>
        }
        right={
          <>
            {tab === "history" ? <DaysRangeChips days={days} onDays={setDays} /> : null}
            <ListControlSearch
              aria-label={tab === "history" ? "搜索查询记录" : "搜索报告"}
              onValueChange={setSearch}
              placeholder={tab === "history" ? "搜索查询记录" : "搜索报告"}
              value={search}
            />
          </>
        }
      />

      <ListScrollBody>
        {tab === "history" ? (
          <QueryHistorySection
            catalog={catalogQuery.data}
            days={days}
            offset={offset}
            onOffset={setOffset}
            principal={principal}
            search={search}
          />
        ) : (
          <ReportsListSection
            offset={offset}
            onOffset={setOffset}
            principal={principal}
            scope={tab}
            search={search}
          />
        )}
      </ListScrollBody>
    </ListPageBody>
  );
}

function ReportsListSection({
  scope,
  search,
  offset,
  onOffset,
  principal,
}: {
  scope: "all" | "mine" | "archived";
  search: string;
  offset: number;
  onOffset: (next: number) => void;
  principal: PrincipalDto | null | undefined;
}): React.ReactElement {
  const router = useRouter();
  const [boardTarget, setBoardTarget] = useState<ReportDto | null>(null);

  const reportsQuery = useQuery(reportsQueryOptions({ scope }));
  const archiveReport = useArchiveReportMutation();
  const restoreReport = useRestoreReportMutation();

  const filtered = useMemo(() => {
    const list = reportsQuery.data ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((row) => {
      const typeLabel = chartTitles[row.presentation.type];
      return row.name.toLowerCase().includes(q) || typeLabel.includes(q);
    });
  }, [reportsQuery.data, search]);

  const { rows: sortedRows, sort, toggle } = useTableSort(filtered, REPORT_SORT_ACCESSORS);
  const pageRows = sortedRows.slice(offset, offset + PAGE_SIZE);
  const isArchived = scope === "archived";
  const canAuthor = canAuthorAssets(principal);

  const handleArchive = (row: ReportDto) => {
    archiveReport.mutate(
      { id: row.id, if_revision: row.revision },
      {
        onSuccess: (archived) => {
          toastWithUndo({
            title: `已归档「${row.name}」`,
            undo: () => restoreReport.mutateAsync({ id: row.id, if_revision: archived.revision }),
          });
        },
        onError: (reason) => toastMutationFailure("归档报告失败", reason),
      },
    );
  };

  const handleRestore = (row: ReportDto) => {
    restoreReport.mutate(
      { id: row.id, if_revision: row.revision },
      {
        onSuccess: (restored) => {
          toastWithUndo({
            title: `已恢复「${row.name}」`,
            undo: () => archiveReport.mutateAsync({ id: row.id, if_revision: restored.revision }),
          });
        },
        onError: (reason) => toastMutationFailure("恢复报告失败", reason),
      },
    );
  };

  if (reportsQuery.error) {
    return (
      <Alert variant="error">
        <AlertTitle>{getErrorMessage(reportsQuery.error, "加载报告列表失败")}</AlertTitle>
      </Alert>
    );
  }

  if (reportsQuery.isPending) {
    return <LoadingMark className="py-16" label="正在加载报告" />;
  }

  if ((reportsQuery.data?.length ?? 0) === 0) {
    return (
      <EmptyPanel
        action={
          !isArchived ? (
            <Button
              onClick={() => void router.navigate({ href: SHELL_PATHS.explore })}
              variant="filled"
            >
              <PlusIcon aria-hidden="true" />
              新建探索
            </Button>
          ) : undefined
        }
        description={
          isArchived
            ? "归档的报告会保留在这里，随时可以恢复。"
            : "前往工作台探索指标并保存报告，或在「查询记录」中一键另存为报告。"
        }
        icon={<ChartBarIcon />}
        text={isArchived ? "没有已归档的报告" : "还没有保存的报告"}
      />
    );
  }

  if (sortedRows.length === 0) {
    return <EmptyPanel description="请尝试调整搜索关键词。" text="没有匹配的报告" />;
  }

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead k="name" label="名称" onToggle={toggle} sort={sort} />
            <SortableHead
              className="min-w-[110px]"
              k="type"
              label="图型"
              onToggle={toggle}
              sort={sort}
            />
            <TableHead className="min-w-[100px]">可见范围</TableHead>
            <SortableHead
              className="min-w-[150px]"
              k="updated"
              label="更新时间"
              onToggle={toggle}
              sort={sort}
            />
            <TableHead className="w-12" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {pageRows.map((row) => {
            const editable = canEditAsset(row, principal);
            const href = `${SHELL_PATHS.reports}/${encodeURIComponent(row.id)}`;
            return (
              <TableRow key={row.id}>
                <TableCell>
                  <div className="flex min-w-0 items-center gap-2">
                    <ResourceName
                      className={isArchived ? "text-pa-muted" : undefined}
                      href={href}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                          return;
                        event.preventDefault();
                        void router.navigate({ href });
                      }}
                    >
                      {row.name}
                    </ResourceName>
                    {row.is_official ? (
                      <Badge variant="success">
                        <StarIcon aria-hidden="true" />
                        官方
                      </Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  <ListCategoryPill>{chartTitles[row.presentation.type]}</ListCategoryPill>
                </TableCell>
                <TableCell className="text-pa-muted text-xs">
                  {VISIBILITY_LABELS[row.visibility]}
                </TableCell>
                <TableCell className="text-pa-muted tabular-nums">
                  {formatTimestamp(row.updated_at)}
                </TableCell>
                <TableCell className="py-1 text-right">
                  <RowMenu label={`操作 ${row.name}`}>
                    <MenuItem onClick={() => void router.navigate({ href })}>
                      <ExternalLinkIcon aria-hidden="true" />
                      在工作台打开
                    </MenuItem>
                    {!isArchived && canAuthor ? (
                      <MenuItem onClick={() => setBoardTarget(row)}>
                        <BookmarkPlusIcon aria-hidden="true" />
                        添加到看板
                      </MenuItem>
                    ) : null}
                    {editable && !isArchived ? (
                      <MenuItem onClick={() => handleArchive(row)}>
                        <ArchiveIcon aria-hidden="true" />
                        归档
                      </MenuItem>
                    ) : null}
                    {editable && isArchived ? (
                      <MenuItem onClick={() => handleRestore(row)}>
                        <ArchiveRestoreIcon aria-hidden="true" />
                        恢复
                      </MenuItem>
                    ) : null}
                  </RowMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {sortedRows.length > PAGE_SIZE ? (
        <TablePager
          offset={offset}
          onOffset={onOffset}
          pageSize={PAGE_SIZE}
          total={sortedRows.length}
        />
      ) : null}

      {boardTarget ? (
        <AddToBoardDialog
          onOpenChange={(open) => {
            if (!open) setBoardTarget(null);
          }}
          open
          principal={principal}
          reportId={boardTarget.id}
          reportName={boardTarget.name}
        />
      ) : null}
    </>
  );
}

function QueryHistorySection({
  days,
  search,
  offset,
  onOffset,
  catalog,
  principal,
}: {
  days: number;
  search: string;
  offset: number;
  onOffset: (next: number) => void;
  catalog: CatalogDto | undefined;
  principal: PrincipalDto | null | undefined;
}): React.ReactElement {
  const router = useRouter();
  const [saveTarget, setSaveTarget] = useState<{
    run: QueryRunListItemDto;
    title: string;
  } | null>(null);

  const fromDate = useMemo(() => isoDateDaysAgo(days), [days]);
  const runsQuery = useQuery(queryRunsQueryOptions({ from: fromDate, limit: 200 }));
  const canAuthor = canAuthorAssets(principal);

  const enriched = useMemo(() => {
    const items = runsQuery.data ?? [];
    return items.map((run) => {
      const title = buildQuerySummaryTitle(run.query, catalog);
      const timeLabel = formatTimeSummary(run.query.time, run.metadata.as_of_month);
      return { run, title, timeLabel };
    });
  }, [catalog, runsQuery.data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return enriched;
    return enriched.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.timeLabel.toLowerCase().includes(q) ||
        chartTitles[item.run.presentation.type].includes(q),
    );
  }, [enriched, search]);

  const pageRows = filtered.slice(offset, offset + PAGE_SIZE);

  if (runsQuery.error) {
    return (
      <Alert variant="error">
        <AlertTitle>{getErrorMessage(runsQuery.error, "加载查询记录失败")}</AlertTitle>
      </Alert>
    );
  }

  if (runsQuery.isPending) {
    return <LoadingMark className="py-16" label="正在加载查询记录" />;
  }

  if (enriched.length === 0) {
    return (
      <EmptyPanel
        action={
          <Button
            onClick={() => void router.navigate({ href: SHELL_PATHS.explore })}
            variant="filled"
          >
            <PlusIcon aria-hidden="true" />
            前往探索
          </Button>
        }
        description={`近 ${days} 天内没有执行过的查询记录。`}
        icon={<HistoryIcon />}
        text="暂无查询记录"
      />
    );
  }

  if (filtered.length === 0) {
    return <EmptyPanel description="换个关键词试试。" text="没有匹配的查询记录" />;
  }

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-40">查询时间</TableHead>
            <TableHead>分析摘要</TableHead>
            <TableHead className="w-28">图型</TableHead>
            <TableHead className="w-36 text-right">结果规模</TableHead>
            <TableHead className="w-16" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {pageRows.map(({ run, title, timeLabel }) => {
            const exploreHref = `${SHELL_PATHS.explore}?from_run=${encodeURIComponent(run.run_id)}`;
            return (
              <TableRow key={run.run_id}>
                <TableCell className="text-pa-muted tabular-nums">
                  {formatTimestamp(run.created_at)}
                </TableCell>
                <TableCell>
                  <div className="flex min-w-0 flex-col">
                    <ResourceName
                      href={exploreHref}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                          return;
                        event.preventDefault();
                        void router.navigate({ href: exploreHref });
                      }}
                    >
                      {title}
                    </ResourceName>
                    <span className="truncate text-pa-faint text-xs">{timeLabel}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <ListCategoryPill>{chartTitles[run.presentation.type]}</ListCategoryPill>
                </TableCell>
                <TableCell className="text-right text-pa-muted tabular-nums">
                  {run.metadata.row_count} 行 · {Math.round(run.metadata.duration_ms)} ms
                </TableCell>
                <TableCell className="py-1 text-right">
                  <RowMenu label={`查询记录操作 ${title}`}>
                    <MenuItem onClick={() => void router.navigate({ href: exploreHref })}>
                      <ExternalLinkIcon aria-hidden="true" />
                      在工作台打开
                    </MenuItem>
                    {canAuthor ? (
                      <MenuItem onClick={() => setSaveTarget({ run, title })}>
                        <SaveIcon aria-hidden="true" />
                        另存为报告
                      </MenuItem>
                    ) : null}
                  </RowMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {filtered.length > PAGE_SIZE ? (
        <TablePager
          offset={offset}
          onOffset={onOffset}
          pageSize={PAGE_SIZE}
          total={filtered.length}
        />
      ) : null}

      {saveTarget ? (
        <SaveReportDialog
          initialName={saveTarget.title}
          isAdmin={principal?.role === "admin"}
          mode="save"
          onOpenChange={(open) => {
            if (!open) setSaveTarget(null);
          }}
          onSaved={(created) => {
            void router.navigate({
              href: `${SHELL_PATHS.reports}/${encodeURIComponent(created.id)}`,
            });
          }}
          open
          presentation={saveTarget.run.presentation}
          query={saveTarget.run.query}
        />
      ) : null}
    </>
  );
}
