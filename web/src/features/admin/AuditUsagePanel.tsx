import { encodeCsv } from "@pa/kernel/protocol";
import { downloadText } from "#/lib/download";
import { auditEntries, governanceQueryOptions } from "#/queries";
import { toastManager } from "#/ui/index";
import type { AuditCounts, AuditFriction, KernelAuditOverview } from "@pa/server/console-protocol";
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
import {
  auditActionLabel,
  auditChannel,
  auditCsvRows,
  auditError,
  auditOrigins,
  formatDuration,
  formatSuccessRate,
} from "./audit_format";
import { formatAdminDateTime } from "./users_guard";

type AuditFilters = {
  action?: string;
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
  const [member, setMember] = useState("");
  const [exporting, setExporting] = useState(false);
  const meta = useQuery(governanceQueryOptions).data?.sensitivity_domain_meta;
  async function exportAudit() {
    setExporting(true);
    try {
      const { limit: _, offset: __, ...scope } = params;
      const exported = await auditEntries(scope);
      downloadText(
        "审计明细.csv",
        encodeCsv(auditCsvRows(exported.entries, (tag) => meta?.[tag]?.title ?? tag)),
        "text/csv;charset=utf-8",
      );
      if (exported.truncated)
        toastManager.add({
          type: "warning",
          title: `仅导出最近 ${exported.entries.length} 条，共 ${exported.total} 条`,
          description: "请缩小时间范围或筛选条件后分批导出。",
        });
    } catch (e) {
      toastManager.add({ type: "error", title: errorText(e) ?? "导出失败" });
    } finally {
      setExporting(false);
    }
  }
  const error = errorText(overview.error);
  const hasFilters = Boolean(filters.action || filters.user_id || filters.outcome);
  // Reading named records can be filtered for even when nobody did, to confirm exactly that.
  const actions = new Set(["inspect_records", ...(data?.by_action ?? []).map((row) => row.action)]);

  function update(patch: Partial<AuditFilters>): void {
    setFilters((current) => ({ ...current, ...patch, offset: 0 }));
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        {filters.user_id && (
          <Button size="xs" onClick={() => update({ user_id: undefined })}>
            {member} ×
          </Button>
        )}
        <Button
          size="xs"
          className="ml-auto"
          disabled={!data?.recent_total}
          loading={exporting}
          onClick={() => void exportAudit()}
        >
          导出当前审计明细 CSV
        </Button>
      </div>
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
              onValueChange={(next) => update({ action: next === ALL_VALUE ? undefined : next })}
              options={[
                { value: ALL_VALUE, label: "全部动作" },
                ...[...actions].map((action) => ({
                  value: action,
                  label: auditActionLabel(action),
                })),
              ]}
              value={filters.action ?? ALL_VALUE}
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
              onOpen={(action) => update({ action })}
              rows={data.by_action.map((row) => ({
                ...row,
                id: row.action,
                label: auditActionLabel(row.action),
              }))}
              selected={filters.action}
              title="动作分布"
            />
            <AuditDistribution
              onOpen={(userId) => {
                const u = data.by_user.find((row) => row.user_id === userId);
                setMember(
                  [u?.user_name, u?.user_email].filter(Boolean).join(" · ") || "已注销用户",
                );
                update({ user_id: userId });
              }}
              rows={data.by_user.map((row) => ({
                ...row,
                id: row.user_id,
                label: row.user_name ?? row.user_email ?? "已注销用户",
              }))}
              selected={filters.user_id}
              title="成员排行"
            />
          </div>
          <FrictionPanel friction={data.friction} />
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
  selected,
  onOpen,
}: {
  title: string;
  selected: string | undefined;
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
                    aria-pressed={row.id === selected}
                    className="h-auto max-w-full truncate px-0 py-0 text-left aria-pressed:font-medium"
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

type FrictionRow = AuditFriction["zero_hit_searches"][number] & {
  /** What was asked for, where the entry names it. */
  subject?: string | null;
  error_code?: string | null;
};

function FrictionSignal({
  title,
  hint,
  empty,
  rows,
}: {
  title: string;
  hint: string;
  empty: string;
  rows: readonly FrictionRow[];
}): ReactElement {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col">
      <div className="px-4 pb-2">
        <h4 className="font-book text-primary text-xs">{title}</h4>
        <p className="text-2xs text-secondary leading-5">{hint}</p>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 pb-4 text-2xs text-tertiary">{empty}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>对象与动作</TableHead>
              <TableHead>渠道</TableHead>
              <TableHead className="text-right">次数</TableHead>
              <TableHead>最近出现</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ action, channel, count, last_seen, subject, error_code }) => (
              <TableRow
                key={[action, channel, subject, error_code].map((part) => part ?? "").join("|")}
              >
                <TableCell className="max-w-56">
                  {subject ? (
                    <div className="truncate text-primary" title={subject}>
                      {subject}
                    </div>
                  ) : null}
                  <div className={subject ? "truncate text-2xs text-secondary" : "truncate"}>
                    {auditActionLabel(action)}
                    {error_code ? ` · ${auditError(error_code)}` : ""}
                  </div>
                </TableCell>
                <TableCell className="text-secondary">{auditChannel(channel)}</TableCell>
                <TableCell className="text-right tabular-nums">{count}</TableCell>
                <TableCell className="text-secondary tabular-nums">
                  {formatAdminDateTime(last_seen)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** Where people and agents run into the edge of the catalog, for deciding what to build next. */
function FrictionPanel({ friction }: { friction: AuditFriction }): ReactElement {
  return (
    <Card>
      <CardHeader className="p-4">
        <CardTitle render={<h3>分析缺口与摩擦</h3>} />
        <CardDescription>
          汇总 MCP、AI 助手与控制台没有找到或没有查到的内容。只记录标识与次数，不保存搜索原文。
        </CardDescription>
      </CardHeader>
      <div className="grid gap-4 xl:grid-cols-3">
        <FrictionSignal
          empty="没有引用不存在的对象"
          hint="引用了目录中没有的指标、视图或看板"
          rows={friction.unknown_references.map((row) => ({ ...row, subject: row.target }))}
          title="未知引用"
        />
        <FrictionSignal
          empty="没有返回空结果的查询"
          hint="查询成功但没有任何数据"
          rows={friction.empty_queries.map((row) => ({ ...row, subject: row.unit_id }))}
          title="空结果查询"
        />
        <FrictionSignal
          empty="没有零命中的搜索"
          hint="在目录或成员中没有搜到匹配项"
          rows={friction.zero_hit_searches}
          title="零命中搜索"
        />
      </div>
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
                  <Badge variant="error">{auditError(row.error_code)}</Badge>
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
  const meta = useQuery(governanceQueryOptions).data?.sensitivity_domain_meta;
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
              <TableHead>渠道</TableHead>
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
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1">
                    {auditActionLabel(entry.action)}
                    {auditOrigins(entry).map((origin) => (
                      <Badge key={origin}>{origin}</Badge>
                    ))}
                  </div>
                </TableCell>
                <TableCell className="text-secondary">
                  {auditChannel(entry.channel ?? null)}
                </TableCell>
                <TableCell className="max-w-56 truncate text-secondary">
                  {entry.unit_id
                    ? `${entry.unit_id}${entry.unit_version ? `@${entry.unit_version}` : ""}`
                    : (entry.run_id ?? "—")}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {entry.sensitivity_tags.map((tag) => (
                      <Badge key={tag}>{meta?.[tag]?.title ?? tag}</Badge>
                    ))}
                    {entry.suppressed_cell_count > 0 ? (
                      <Badge variant="warning">隐藏 {entry.suppressed_cell_count}</Badge>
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
                    <Badge variant="error">{auditError(entry.error_code)}</Badge>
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
