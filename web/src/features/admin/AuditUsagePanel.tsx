import type { AuditCounts, KernelAuditOverview } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { AUDIT_PAGE_SIZE, auditQueryOptions, DEFAULT_AUDIT_DAYS } from "#/queries";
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
  ListControlCategory,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
} from "#/ui/index";
import { auditActionLabel, formatDuration, formatSuccessRate } from "./audit_format";
import { formatAdminDateTime } from "./users_guard";

type AuditFilters = {
  action?: string;
  pii_only?: boolean;
  user_id?: string;
  outcome?: "ok" | "error";
  offset: number;
};

const ALL_VALUE = "__all__";
const EMPTY_FILTERS: AuditFilters = { offset: 0 };
const OUTCOME_OPTIONS = [
  { value: ALL_VALUE, label: "全部结果" },
  { value: "ok", label: "成功" },
  { value: "error", label: "报错" },
];

/** Kernel audit: who ran which governed action, with what outcome; never row contents. */
export function AuditUsagePanel(): ReactElement {
  const [days, setDays] = useState(DEFAULT_AUDIT_DAYS);
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);
  const params = useMemo(() => ({ days, limit: AUDIT_PAGE_SIZE, ...filters }), [days, filters]);
  const overview = useQuery(auditQueryOptions(params));
  const data = overview.data;
  const error = errorText(overview.error);
  const hasFilters = Boolean(
    filters.action || filters.user_id || filters.outcome || filters.pii_only,
  );

  function update(patch: Partial<AuditFilters>): void {
    setFilters((current) => ({ ...current, ...patch, offset: 0 }));
  }

  return (
    <div className="flex flex-col gap-5">
      <ListControlBar
        left={
          <>
            <ListControlCategory
              aria-label="调用结果"
              onValueChange={(next) =>
                update({ outcome: next === "ok" || next === "error" ? next : undefined })
              }
              options={OUTCOME_OPTIONS}
              value={filters.outcome ?? ALL_VALUE}
            />
            <ListControlCategory
              aria-label="按动作筛选"
              onValueChange={(next) =>
                update({
                  action: next === ALL_VALUE || next === "inspect_records" ? undefined : next,
                  pii_only: next === "inspect_records",
                })
              }
              options={[
                { value: ALL_VALUE, label: "全部动作" },
                { value: "inspect_records", label: "仅实名下钻" },
                ...(data?.by_action ?? [])
                  .filter((row) => row.action !== "inspect_records")
                  .map((row) => ({
                    value: row.action,
                    label: auditActionLabel(row.action),
                  })),
              ]}
              value={filters.pii_only ? "inspect_records" : (filters.action ?? ALL_VALUE)}
            />
            {hasFilters ? (
              <Button onClick={() => setFilters(EMPTY_FILTERS)} size="xs" variant="tertiary">
                <XIcon aria-hidden="true" />
                清除筛选
              </Button>
            ) : null}
          </>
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

      {error ? (
        <Alert variant="error">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}

      {overview.isPending && !data ? <LoadingMark className="py-16" /> : null}

      {data ? (
        <div
          className={overview.isFetching ? "flex flex-col gap-5 opacity-60" : "flex flex-col gap-5"}
        >
          <AuditKpiStrip overview={data.overview} />
          <div className="grid gap-5 lg:grid-cols-2">
            <AuditDistribution
              onOpen={(action) => update({ action, pii_only: false })}
              rows={data.by_action.map((row) => ({
                ...row,
                id: row.action,
                label: auditActionLabel(row.action),
              }))}
              title="动作分布"
            />
            <AuditDistribution
              onOpen={(userId) => update({ user_id: userId })}
              rows={data.by_user.map((row) => ({
                ...row,
                id: row.user_id,
                label: row.user_name ?? row.user_email ?? "已注销用户",
              }))}
              title="成员排行"
            />
          </div>
          <AuditErrorGroups groups={data.error_groups} />
          <AuditRecent
            data={data}
            offset={filters.offset}
            onOffset={(offset) => setFilters((c) => ({ ...c, offset }))}
          />
        </div>
      ) : null}
    </div>
  );
}

function AuditKpiStrip({ overview }: { overview: KernelAuditOverview["overview"] }): ReactElement {
  const items = [
    { label: "总调用", value: overview.count.toLocaleString("zh-CN") },
    { label: "活跃成员", value: overview.active_users.toLocaleString("zh-CN") },
    { label: "成功率", value: formatSuccessRate(overview) },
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

function AuditDistribution({
  title,
  rows,
  onOpen,
}: {
  title: string;
  rows: (AuditCounts & { id: string; label: string })[];
  onOpen: (id: string) => void;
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
              <TableHead className="text-right">调用</TableHead>
              <TableHead className="text-right">报错</TableHead>
              <TableHead className="text-right">成功率</TableHead>
              <TableHead className="text-right">平均耗时</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="max-w-48">
                  <Button
                    className="h-auto max-w-full truncate px-0 py-0 text-left"
                    onClick={() => onOpen(row.id)}
                    size="xs"
                    variant="tertiary"
                  >
                    {row.label}
                  </Button>
                </TableCell>
                <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.errors > 0 ? <Badge variant="error">{row.errors}</Badge> : "0"}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatSuccessRate(row)}</TableCell>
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

function AuditErrorGroups({
  groups,
}: {
  groups: KernelAuditOverview["error_groups"];
}): ReactElement {
  return (
    <Card>
      <CardHeader className="p-4">
        <CardTitle render={<h3>报错归类</h3>} />
      </CardHeader>
      {groups.length === 0 ? (
        <EmptyPanel text="所选范围内没有报错" />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>动作</TableHead>
              <TableHead>错误代码</TableHead>
              <TableHead className="text-right">次数</TableHead>
              <TableHead>最近出现</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((row) => (
              <TableRow key={`${row.action}:${row.error_code ?? ""}`}>
                <TableCell>{auditActionLabel(row.action)}</TableCell>
                <TableCell>
                  <Badge variant="error">{row.error_code ?? "UNKNOWN"}</Badge>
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
  );
}

function AuditRecent({
  data,
  offset,
  onOffset,
}: {
  data: KernelAuditOverview;
  offset: number;
  onOffset: (offset: number) => void;
}): ReactElement {
  return (
    <Card>
      <CardHeader className="p-4">
        <CardTitle render={<h3>调用明细</h3>} />
        <CardDescription>仅记录动作、对象与治理标签，不含任何结果数据。</CardDescription>
      </CardHeader>
      {data.recent.length === 0 ? (
        <EmptyPanel text="暂无调用记录" />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>时间</TableHead>
              <TableHead>成员</TableHead>
              <TableHead>动作</TableHead>
              <TableHead>对象</TableHead>
              <TableHead>治理</TableHead>
              <TableHead>结果</TableHead>
              <TableHead className="text-right">耗时</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.recent.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="text-secondary tabular-nums">
                  {formatAdminDateTime(entry.created_at)}
                </TableCell>
                <TableCell className="max-w-36 truncate">
                  {entry.user_name ?? "已注销用户"}
                  <div className="text-2xs text-secondary">{entry.user_email}</div>
                </TableCell>
                <TableCell>{auditActionLabel(entry.action)}</TableCell>
                <TableCell className="max-w-56 truncate text-secondary">
                  {entry.unit_id
                    ? `${entry.unit_id}${entry.unit_version ? `@${entry.unit_version}` : ""}`
                    : (entry.run_id ?? "—")}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {entry.sensitivity_tags.map((tag) => (
                      <Badge key={tag}>{tag}</Badge>
                    ))}
                    {entry.suppressed_cell_count > 0 ? (
                      <Badge variant="warning">抑制 {entry.suppressed_cell_count}</Badge>
                    ) : null}
                    {entry.sensitivity_tags.length === 0 && entry.suppressed_cell_count === 0
                      ? "—"
                      : null}
                  </div>
                </TableCell>
                <TableCell>
                  {entry.outcome === "ok" ? (
                    <Badge variant="success">成功</Badge>
                  ) : (
                    <Badge variant="error">{entry.error_code ?? "报错"}</Badge>
                  )}
                </TableCell>
                <TableCell className="text-right text-secondary tabular-nums">
                  {formatDuration(entry.duration_ms)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {data.recent_total > AUDIT_PAGE_SIZE || offset > 0 ? (
        <TablePager
          offset={offset}
          onOffset={onOffset}
          pageSize={AUDIT_PAGE_SIZE}
          total={data.recent_total}
        />
      ) : null}
    </Card>
  );
}
