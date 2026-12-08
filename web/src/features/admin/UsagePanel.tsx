import { LoadingMark } from "@pa/result-view";
import type { UsageSummaryDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import {
  type Dispatch,
  type ReactElement,
  type SetStateAction,
  useEffect,
  useMemo,
  useState,
} from "react";
import { errorText } from "#/lib/errors";
import {
  DEFAULT_USAGE_DAYS,
  USAGE_LOGS_PAGE_SIZE,
  usageLogsQueryOptions,
  usageOverviewQueryOptions,
} from "#/queries";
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
import { formatAdminDateTime } from "./users_guard";

const SUB_TABS = [
  { value: "overview", label: "概览与分布" },
  { value: "diagnostics", label: "未解决诊断" },
  { value: "logs", label: "调用明细" },
] as const;

export type UsageView = (typeof SUB_TABS)[number]["value"];
type LogOutcome = UsageSummaryDto["recent_logs"][number]["outcome"];
type UserDirectory = Map<string, { name: string; email: string }>;

const ALL_VALUE = "__all__";
const OUTCOME_OPTIONS = [
  { value: ALL_VALUE, label: "全部" },
  { value: "ok", label: "成功" },
  { value: "error", label: "报错" },
];

function formatSuccessRate(count: number, errors: number): string {
  return count > 0 ? `${(((count - errors) / count) * 100).toFixed(1)}%` : "—";
}

function formatDuration(durationMs: number | null): string {
  return durationMs === null ? "—" : `${Math.round(durationMs)} ms`;
}

export function UsagePanel({
  view,
  onViewChange,
}: {
  view: UsageView;
  onViewChange: (view: UsageView) => void;
}): ReactElement {
  const [days, setDays] = useState(DEFAULT_USAGE_DAYS);
  const [filters, setFilters] = useState<UsageLogFilters>(EMPTY_LOG_FILTERS);
  const summary = useQuery(usageOverviewQueryOptions(days));

  function showLogs(filter: Pick<UsageLogFilters, "capability" | "user_id">) {
    setFilters({ ...EMPTY_LOG_FILTERS, ...filter });
    onViewChange("logs");
  }

  return (
    <div className="flex flex-col gap-5">
      <ListControlBar
        left={
          <ListSegmentGroup label="使用统计视图">
            {SUB_TABS.map((tab) => (
              <ListSegment
                key={tab.value}
                onClick={() => onViewChange(tab.value)}
                selected={view === tab.value}
              >
                {tab.label}
              </ListSegment>
            ))}
          </ListSegmentGroup>
        }
        right={
          <DaysRangeChips
            days={days}
            onDays={(next) => {
              setDays(next);
              setFilters((current) => ({ ...current, offset: 0 }));
            }}
          />
        }
      />

      {view === "logs" ? (
        <UsageLogView
          days={days}
          filters={filters}
          setFilters={setFilters}
          summary={summary.data}
        />
      ) : (
        <>
          <UsageQueryStatus error={summary.error} pending={summary.isPending} />
          {summary.data &&
            (view === "overview" ? (
              <UsageOverview data={summary.data} showLogs={showLogs} />
            ) : (
              <UsageDiagnostics data={summary.data} />
            ))}
        </>
      )}
    </div>
  );
}

type UsageLogFilters = {
  search?: string;
  capability?: string;
  user_id?: string;
  outcome?: LogOutcome;
  offset: number;
};

const EMPTY_LOG_FILTERS: UsageLogFilters = { offset: 0 };

function UsageQueryStatus({ error, pending }: { error: unknown; pending: boolean }) {
  const message = errorText(error);
  if (message)
    return (
      <Alert variant="error">
        <AlertTitle>{message}</AlertTitle>
      </Alert>
    );
  return pending ? <LoadingMark className="py-16" /> : null;
}

function UsageLogView({
  days,
  filters,
  setFilters,
  summary,
}: {
  days: number;
  filters: UsageLogFilters;
  setFilters: Dispatch<SetStateAction<UsageLogFilters>>;
  summary?: UsageSummaryDto;
}) {
  const [searchInput, setSearchInput] = useState(filters.search ?? "");
  const search = searchInput.trim() || undefined;
  useEffect(() => {
    if (search === filters.search) return;
    const timer = setTimeout(() => {
      setFilters((current) => ({ ...current, search, offset: 0 }));
    }, 250);
    return () => clearTimeout(timer);
  }, [filters.search, search, setFilters]);

  const detail = useQuery(usageLogsQueryOptions({ days, ...filters }));
  const userDirectory = useMemo(
    () =>
      new Map(
        [...(summary?.users ?? []), ...(detail.data?.users ?? [])].map((user) => [
          user.user_id,
          user,
        ]),
      ),
    [summary?.users, detail.data?.users],
  );
  const hasFilters = Boolean(
    searchInput || filters.search || filters.capability || filters.user_id || filters.outcome,
  );
  const capabilityOptions = [
    { value: ALL_VALUE, label: "全部能力" },
    ...(summary?.by_capability ?? []).map((row) => ({ value: row.capability, label: row.label })),
  ];
  const userOptions = [
    { value: ALL_VALUE, label: "全部成员" },
    ...(summary?.by_user ?? []).map(({ user_id }) => {
      const user = userDirectory.get(user_id);
      return { value: user_id, label: user ? `${user.name}（${user.email}）` : "成员账号" };
    }),
  ];

  function updateFilters(patch: Partial<UsageLogFilters>) {
    setFilters((current) => ({ ...current, ...patch, offset: 0 }));
  }

  return (
    <>
      <ListControlBar
        left={
          <>
            <UsageFilter
              label="调用结果"
              items={OUTCOME_OPTIONS}
              value={filters.outcome ?? ALL_VALUE}
              onChange={(next) =>
                updateFilters({ outcome: next === "ok" || next === "error" ? next : undefined })
              }
            />
            <UsageFilter
              label="按能力筛选"
              items={capabilityOptions}
              value={filters.capability ?? ALL_VALUE}
              onChange={(next) =>
                updateFilters({ capability: next === ALL_VALUE ? undefined : next })
              }
            />
            <UsageFilter
              label="按成员筛选"
              items={userOptions}
              value={filters.user_id ?? ALL_VALUE}
              onChange={(next) => updateFilters({ user_id: next === ALL_VALUE ? undefined : next })}
            />
            {hasFilters ? (
              <Button
                onClick={() => {
                  setSearchInput("");
                  setFilters(EMPTY_LOG_FILTERS);
                }}
                size="compact"
                variant="subtle"
              >
                <XIcon aria-hidden="true" />
                清除筛选
              </Button>
            ) : null}
          </>
        }
        right={
          <ListControlSearch
            aria-label="搜索调用记录"
            onValueChange={setSearchInput}
            placeholder="搜索对象、能力或报错"
            value={searchInput}
          />
        }
      />
      <UsageQueryStatus error={detail.error} pending={detail.isPending} />
      {detail.data ? (
        <section aria-label="调用明细">
          <UsageLogs
            logs={detail.data.recent_logs}
            userDirectory={userDirectory}
            hasFilters={hasFilters}
          />
          {detail.data.recent_logs_total > 0 || filters.offset > 0 ? (
            <TablePager
              offset={filters.offset}
              onOffset={(offset) => setFilters((current) => ({ ...current, offset }))}
              pageSize={USAGE_LOGS_PAGE_SIZE}
              total={detail.data.recent_logs_total}
            />
          ) : null}
        </section>
      ) : null}
    </>
  );
}

function UsageOverview({
  data,
  showLogs,
}: {
  data: UsageSummaryDto;
  showLogs: (filter: Pick<UsageLogFilters, "capability" | "user_id">) => void;
}) {
  const users = new Map(data.users.map((user) => [user.user_id, user]));
  return (
    <>
      <UsageKpiStrip overview={data.overview} />
      <UsageDistribution
        title="能力分布"
        rows={data.by_capability.map((row) => ({
          ...row,
          id: row.capability,
          onOpen: () => showLogs({ capability: row.capability }),
        }))}
      />
      <UsageDistribution
        title="成员排行"
        rows={data.by_user.map((row) => ({
          ...row,
          id: row.user_id,
          label: users.get(row.user_id)?.name || "成员账号",
          email: users.get(row.user_id)?.email,
          onOpen: () => showLogs({ user_id: row.user_id }),
        }))}
      />
    </>
  );
}

function UsageFilter({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <Select
      items={items}
      onValueChange={(next) => typeof next === "string" && onChange(next)}
      value={value}
    >
      <SelectTrigger aria-label={label} className="w-auto min-w-24 max-w-56" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function UsageKpiStrip({ overview }: { overview: UsageSummaryDto["overview"] }): ReactElement {
  const items = [
    { label: "总调用", value: overview.count.toLocaleString("zh-CN") },
    { label: "活跃成员", value: overview.active_users.toLocaleString("zh-CN") },
    { label: "成功率", value: formatSuccessRate(overview.count, overview.errors) },
    {
      label: "平均耗时",
      value: formatDuration(overview.count > 0 ? overview.avg_duration_ms : null),
    },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <Card key={item.label}>
          <CardHeader className="p-4">
            <CardDescription>{item.label}</CardDescription>
            <CardTitle className="font-medium text-2xl tabular-nums">{item.value}</CardTitle>
          </CardHeader>
        </Card>
      ))}
    </div>
  );
}

type DistributionRow = Pick<UsageSummaryDto["overview"], "count" | "errors" | "avg_duration_ms"> & {
  id: string;
  label: string;
  email?: string;
  onOpen: () => void;
};

function UsageDistribution({
  title,
  rows,
}: {
  title: string;
  rows: DistributionRow[];
}): ReactElement {
  return (
    <Card>
      <CardHeader className="p-4">
        <CardTitle render={<h3>{title}</h3>} />
      </CardHeader>
      {rows.length === 0 ? (
        <EmptyPanel text="暂无调用记录" />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>名称</TableHead>
              <TableHead className="text-right">调用次数</TableHead>
              <TableHead className="text-right">报错次数</TableHead>
              <TableHead className="text-right">成功率</TableHead>
              <TableHead className="text-right">平均耗时</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <Button
                    className="h-auto flex-col items-start px-0 py-0 text-left"
                    onClick={row.onOpen}
                    size="compact"
                    variant="subtle"
                  >
                    <span>{row.label}</span>
                    {row.email ? (
                      <span className="font-normal text-secondary text-2xs">{row.email}</span>
                    ) : null}
                  </Button>
                </TableCell>
                <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.errors > 0 ? <Badge variant="error">{row.errors}</Badge> : "0"}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatSuccessRate(row.count, row.errors)}
                </TableCell>
                <TableCell className="text-right text-secondary tabular-nums">
                  {formatDuration(row.avg_duration_ms)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

function UsageDiagnostics({ data }: { data: UsageSummaryDto }): ReactElement {
  const diagnostics = data.catalog_diagnostics;
  const stats = [
    { label: "检索总次数", value: diagnostics.total_searches },
    { label: "零命中次数", value: diagnostics.zero_hit_searches },
    { label: "部分未命中次数", value: diagnostics.partial_unmatched_searches },
    { label: "未命中词项数", value: diagnostics.unmatched_term_total },
  ];

  return (
    <>
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2 p-4">
          <CardTitle render={<h3>目录检索缺口概览</h3>} />
          <Button
            render={<Link search={{ tab: "feedback" }} to="/admin" />}
            size="compact"
            variant="subtle"
          >
            查看缺口反馈
          </Button>
        </CardHeader>
        <dl className="grid grid-cols-2 gap-4 border-trans-10 border-t px-4 py-3 md:grid-cols-4">
          {stats.map(({ label, value }) => (
            <div key={label}>
              <dt className="text-secondary text-2xs">{label}</dt>
              <dd className="mt-1 font-medium text-lg tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card>
        <CardHeader className="p-4">
          <CardTitle render={<h3>报错归类</h3>} />
        </CardHeader>
        {data.error_groups.length === 0 ? (
          <EmptyPanel text="暂无已归类报错" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>能力</TableHead>
                <TableHead>错误代码</TableHead>
                <TableHead>报错摘要</TableHead>
                <TableHead className="text-right">次数</TableHead>
                <TableHead>最近出现</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.error_groups.map((row) => (
                <TableRow key={JSON.stringify([row.capability, row.error_code, row.error_summary])}>
                  <TableCell>{row.label}</TableCell>
                  <TableCell>
                    <Badge variant="error">{row.error_code}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-normal break-words">
                    {row.error_summary}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                  <TableCell className="text-secondary tabular-nums">
                    {formatAdminDateTime(row.last_seen)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

function UsageLogs({
  logs,
  userDirectory,
  hasFilters,
}: {
  logs: UsageSummaryDto["recent_logs"];
  userDirectory: UserDirectory;
  hasFilters: boolean;
}): ReactElement {
  if (logs.length === 0) {
    return <EmptyPanel text={hasFilters ? "没有匹配的调用记录" : "此记录区间暂无调用"} />;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>时间</TableHead>
          <TableHead>成员</TableHead>
          <TableHead>能力</TableHead>
          <TableHead>对象</TableHead>
          <TableHead>结果</TableHead>
          <TableHead>报错摘要</TableHead>
          <TableHead className="text-right">耗时</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {logs.map((log) => {
          const user = userDirectory.get(log.user_id);
          return (
            <TableRow key={log.id}>
              <TableCell className="text-secondary tabular-nums">
                {formatAdminDateTime(log.created_at)}
              </TableCell>
              <TableCell>
                <div className="flex flex-col">
                  <span>{user?.name || "成员账号"}</span>
                  {user?.email ? (
                    <span className="text-secondary text-2xs">{user.email}</span>
                  ) : null}
                </div>
              </TableCell>
              <TableCell>{log.label}</TableCell>
              <TableCell className="whitespace-normal break-words">
                {log.subject_label || "—"}
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={log.outcome === "ok" ? "success" : "error"}>
                    {log.outcome === "ok" ? "成功" : "报错"}
                  </Badge>
                  {log.row_count != null ? <Badge>{log.row_count} 行</Badge> : null}
                  {log.truncated ? <Badge variant="warning">已截断</Badge> : null}
                  {log.unmatched_count ? (
                    <Badge variant="warning">{log.unmatched_count} 项未命中</Badge>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="whitespace-normal break-words">
                {log.outcome === "error" ? log.error_summary || "—" : "—"}
              </TableCell>
              <TableCell className="text-right text-secondary tabular-nums">
                {formatDuration(log.duration_ms)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
