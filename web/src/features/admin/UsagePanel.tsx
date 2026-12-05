import { LoadingMark } from "@pa/result-view";
import type { UsageSummaryDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { usageSummaryQueryOptions, usersQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  DaysRangeChips,
  EmptyPanel,
  ListControlBar,
  ListControlSearch,
  ListSegment,
  ListSegmentGroup,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
} from "#/ui/index";
import { clampPage, formatAdminDateTime } from "./users_guard";

type UsageSubTab = "capabilities" | "members" | "logs";

const SUB_TABS: ReadonlyArray<{ value: UsageSubTab; label: string }> = [
  { value: "capabilities", label: "能力分布" },
  { value: "members", label: "成员排行" },
  { value: "logs", label: "调用日志" },
];

const ALL_VALUE = "__all__";
const LOGS_PAGE_SIZE = 20;

function formatSuccessRate(count: number, errors: number): string {
  if (count <= 0) return "—";
  const rate = ((count - errors) / count) * 100;
  return `${rate.toFixed(1)}%`;
}

function formatDuration(avgMs: number, count: number): string {
  if (count <= 0) return "—";
  return `${Math.round(avgMs)} ms`;
}

export function UsagePanel(): ReactElement {
  const [days, setDays] = useState(30);
  const [subTab, setSubTab] = useState<UsageSubTab>("capabilities");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [capabilityFilter, setCapabilityFilter] = useState(ALL_VALUE);
  const [userFilter, setUserFilter] = useState(ALL_VALUE);
  const [logsPage, setLogsPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setLogsPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const activeParams = useMemo(
    () => ({
      days,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
      ...(capabilityFilter !== ALL_VALUE ? { capability: capabilityFilter } : {}),
      ...(userFilter !== ALL_VALUE ? { user_id: userFilter } : {}),
    }),
    [days, debouncedSearch, capabilityFilter, userFilter],
  );

  // Unfiltered window query keeps dropdown filter options intact while narrowing logs.
  const optionsQuery = useQuery(usageSummaryQueryOptions({ days }));
  const summaryQuery = useQuery(usageSummaryQueryOptions(activeParams));
  const usersQuery = useQuery(usersQueryOptions({ page: 1, page_size: 200 }));

  const data = summaryQuery.data;
  const error = errorText(summaryQuery.error);

  const userDirectory = useMemo(() => {
    const map = new Map<string, { name: string; email: string }>();
    for (const user of usersQuery.data?.users ?? []) {
      map.set(user.id, { name: user.name, email: user.email });
    }
    return map;
  }, [usersQuery.data]);

  const resolveUserLabel = (userId: string): string => {
    const user = userDirectory.get(userId);
    if (user) return user.name;
    return "成员账号";
  };

  const resolveUserSecondary = (userId: string): string | null => {
    return userDirectory.get(userId)?.email ?? null;
  };

  const capabilityOptions = useMemo(() => {
    const source = optionsQuery.data?.by_capability ?? data?.by_capability ?? [];
    return [
      { value: ALL_VALUE, label: "全部能力" },
      ...source.map((row) => ({ value: row.capability, label: row.label })),
    ];
  }, [optionsQuery.data, data]);

  const userOptions = useMemo(() => {
    const source = optionsQuery.data?.by_user ?? data?.by_user ?? [];
    return [
      { value: ALL_VALUE, label: "全部成员" },
      ...source.map((row) => {
        const user = userDirectory.get(row.user_id);
        return {
          value: row.user_id,
          label: user ? `${user.name}（${user.email}）` : "成员账号",
        };
      }),
    ];
  }, [optionsQuery.data, data, userDirectory]);

  const totalLogs = data?.recent_logs.length ?? 0;
  const safeLogsPage = clampPage(logsPage, totalLogs, LOGS_PAGE_SIZE);
  const pagedLogs = useMemo(() => {
    if (!data) return [];
    const start = (safeLogsPage - 1) * LOGS_PAGE_SIZE;
    return data.recent_logs.slice(start, start + LOGS_PAGE_SIZE);
  }, [data, safeLogsPage]);

  useEffect(() => {
    if (safeLogsPage !== logsPage) setLogsPage(safeLogsPage);
  }, [safeLogsPage, logsPage]);

  const hasFilters =
    Boolean(debouncedSearch) || capabilityFilter !== ALL_VALUE || userFilter !== ALL_VALUE;

  function jumpToLogs(next: { capability?: string; userId?: string }): void {
    if (next.capability !== undefined) setCapabilityFilter(next.capability);
    if (next.userId !== undefined) setUserFilter(next.userId);
    setLogsPage(1);
    setSubTab("logs");
  }

  return (
    <div className="flex flex-col gap-5">
      <ListControlBar
        left={
          <div className="flex flex-wrap items-center gap-2">
            <ListSegmentGroup label="统计视图">
              {SUB_TABS.map((item) => (
                <ListSegment
                  key={item.value}
                  onClick={() => setSubTab(item.value)}
                  selected={subTab === item.value}
                >
                  {item.label}
                </ListSegment>
              ))}
            </ListSegmentGroup>
            <DaysRangeChips
              days={days}
              onDays={(nextDays) => {
                setDays(nextDays);
                setLogsPage(1);
              }}
            />
          </div>
        }
        right={
          <ListControlSearch
            aria-label="搜索能力或调用记录"
            onValueChange={setSearchInput}
            placeholder="搜索能力或结果"
            value={searchInput}
          />
        }
      />

      {error ? (
        <Alert variant="error">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}

      {summaryQuery.isPending && !data ? (
        <LoadingMark className="py-16" />
      ) : !data ? null : (
        <div
          className={
            summaryQuery.isFetching ? "flex flex-col gap-5 opacity-60" : "flex flex-col gap-5"
          }
        >
          <UsageKpiStrip overview={data.overview} />

          {subTab === "logs" ? (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                items={capabilityOptions}
                onValueChange={(next) => {
                  if (typeof next === "string") {
                    setCapabilityFilter(next);
                    setLogsPage(1);
                  }
                }}
                value={capabilityFilter}
              >
                <SelectTrigger aria-label="按能力筛选" className="w-44" size="sm">
                  <SelectValue>
                    {capabilityOptions.find((opt) => opt.value === capabilityFilter)?.label ??
                      "全部能力"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {capabilityOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>

              <Select
                items={userOptions}
                onValueChange={(next) => {
                  if (typeof next === "string") {
                    setUserFilter(next);
                    setLogsPage(1);
                  }
                }}
                value={userFilter}
              >
                <SelectTrigger aria-label="按成员筛选" className="w-52" size="sm">
                  <SelectValue>
                    {userOptions.find((opt) => opt.value === userFilter)?.label ?? "全部成员"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {userOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>

              {hasFilters ? (
                <Button
                  onClick={() => {
                    setSearchInput("");
                    setDebouncedSearch("");
                    setCapabilityFilter(ALL_VALUE);
                    setUserFilter(ALL_VALUE);
                    setLogsPage(1);
                  }}
                  size="compact"
                  variant="subtle"
                >
                  <XIcon aria-hidden="true" />
                  清除筛选
                </Button>
              ) : null}
            </div>
          ) : null}

          {subTab === "capabilities" ? (
            data.by_capability.length === 0 ? (
              <EmptyPanel text={`近 ${days} 天暂无能力调用记录`} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>能力</TableHead>
                    <TableHead className="text-right">调用次数</TableHead>
                    <TableHead className="text-right">报错次数</TableHead>
                    <TableHead className="text-right">成功率</TableHead>
                    <TableHead className="text-right">平均耗时</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.by_capability.map((row) => (
                    <TableRow
                      className="cursor-pointer"
                      key={row.capability}
                      onClick={() => jumpToLogs({ capability: row.capability })}
                    >
                      <TableCell className="font-medium text-pa-fg">{row.label}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.errors > 0 ? (
                          <Badge variant="error">{row.errors}</Badge>
                        ) : (
                          <span className="text-pa-muted">0</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatSuccessRate(row.count, row.errors)}
                      </TableCell>
                      <TableCell className="text-right text-pa-muted tabular-nums">
                        {formatDuration(row.avg_duration_ms, row.count)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          ) : subTab === "members" ? (
            data.by_user.length === 0 ? (
              <EmptyPanel text={`近 ${days} 天暂无成员调用记录`} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>成员</TableHead>
                    <TableHead className="text-right">调用次数</TableHead>
                    <TableHead className="text-right">报错次数</TableHead>
                    <TableHead className="text-right">成功率</TableHead>
                    <TableHead className="text-right">平均耗时</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.by_user.map((row) => {
                    const email = resolveUserSecondary(row.user_id);
                    return (
                      <TableRow
                        className="cursor-pointer"
                        key={row.user_id}
                        onClick={() => jumpToLogs({ userId: row.user_id })}
                      >
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="font-medium text-pa-fg">
                              {resolveUserLabel(row.user_id)}
                            </span>
                            {email ? <span className="text-pa-muted text-xs">{email}</span> : null}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.errors > 0 ? (
                            <Badge variant="error">{row.errors}</Badge>
                          ) : (
                            <span className="text-pa-muted">0</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatSuccessRate(row.count, row.errors)}
                        </TableCell>
                        <TableCell className="text-right text-pa-muted tabular-nums">
                          {formatDuration(row.avg_duration_ms, row.count)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )
          ) : pagedLogs.length === 0 ? (
            <EmptyPanel
              description={hasFilters ? "尝试清空筛选条件查看全部日志。" : undefined}
              text={hasFilters ? "没有匹配的调用日志" : `近 ${days} 天暂无调用日志`}
            />
          ) : (
            <div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-40">时间</TableHead>
                    <TableHead>成员</TableHead>
                    <TableHead>能力</TableHead>
                    <TableHead>结果</TableHead>
                    <TableHead className="text-right">耗时</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedLogs.map((log) => {
                    const email = resolveUserSecondary(log.user_id);
                    return (
                      <TableRow key={log.id}>
                        <TableCell className="text-pa-muted tabular-nums">
                          {formatAdminDateTime(log.created_at)}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="text-pa-fg">{resolveUserLabel(log.user_id)}</span>
                            {email ? <span className="text-pa-muted text-xs">{email}</span> : null}
                          </div>
                        </TableCell>
                        <TableCell className="font-medium text-pa-fg">{log.label}</TableCell>
                        <TableCell>
                          <Badge variant={log.outcome === "ok" ? "success" : "error"}>
                            {log.outcome === "ok" ? "成功" : "报错"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right text-pa-muted tabular-nums">
                          {log.duration_ms != null ? `${Math.round(log.duration_ms)} ms` : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <TablePager
                offset={(safeLogsPage - 1) * LOGS_PAGE_SIZE}
                onOffset={(nextOffset) => setLogsPage(Math.floor(nextOffset / LOGS_PAGE_SIZE) + 1)}
                pageSize={LOGS_PAGE_SIZE}
                total={totalLogs}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function UsageKpiStrip({ overview }: { overview: UsageSummaryDto["overview"] }): ReactElement {
  const items = [
    { label: "总调用次数", value: overview.count.toLocaleString("zh-CN") },
    { label: "活跃成员", value: overview.active_users.toLocaleString("zh-CN") },
    { label: "成功率", value: formatSuccessRate(overview.count, overview.errors) },
    { label: "平均耗时", value: formatDuration(overview.avg_duration_ms, overview.count) },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <Card key={item.label}>
          <CardHeader className="p-4">
            <CardDescription>{item.label}</CardDescription>
            <CardTitle className="font-semibold text-xl tabular-nums">{item.value}</CardTitle>
          </CardHeader>
        </Card>
      ))}
    </div>
  );
}
