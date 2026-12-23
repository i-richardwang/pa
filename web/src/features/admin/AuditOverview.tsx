import type { AuditCounts, KernelAuditOverview } from "@pa/server/console-protocol";
import { type ReactElement, useState } from "react";
import {
  Button,
  EmptyPanel,
  Section,
  StatLine,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TimeText,
  OpenRow,
  RowOpener,
} from "#/ui/index";
import {
  auditActionLabel,
  type AuditEntryFilter,
  auditError,
  auditMemberLabel,
  formatDuration,
  formatSuccessRate,
} from "./audit_format";

/** How much the service is used, by what and by whom; every row opens the entries behind it. */
export function AuditOverview({
  data,
  onOpen,
}: {
  data: KernelAuditOverview;
  onOpen: (filter: AuditEntryFilter) => void;
}): ReactElement {
  const { overview, by_action, by_user, error_groups } = data;
  if (overview.count === 0) return <EmptyPanel text="这段时间没有记录" />;
  return (
    <div className="flex flex-col gap-9 pb-8">
      <StatLine
        items={[
          { label: "使用次数", value: overview.count.toLocaleString("zh-CN") },
          { label: "活跃成员", value: overview.active_users.toLocaleString("zh-CN") },
          ...(overview.errors > 0 ? [{ label: "成功率", value: formatSuccessRate(overview) }] : []),
          { label: "平均耗时", value: formatDuration(overview.avg_duration_ms) },
        ]}
      />
      <div className="grid gap-x-10 gap-y-9 lg:grid-cols-2">
        <Section title="动作分布">
          <Ranking
            name="动作"
            onOpen={(action) => onOpen({ action })}
            rows={by_action.map((row) => ({
              ...row,
              id: row.action,
              label: auditActionLabel(row.action),
            }))}
          />
        </Section>
        <Section title="成员排行">
          <Ranking
            name="成员"
            onOpen={(user_id) => onOpen({ user_id })}
            rows={by_user.map((row) => ({ ...row, id: row.user_id, label: auditMemberLabel(row) }))}
          />
        </Section>
      </div>
      {error_groups.length > 0 ? (
        <Section title="失败原因">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>原因</TableHead>
                <TableHead className="max-md:hidden">动作</TableHead>
                <TableHead className="text-right">次数</TableHead>
                <TableHead className="text-right md:w-36">最近一次</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {error_groups.map((row) => (
                <OpenRow
                  key={`${row.action}:${row.error_code ?? ""}`}
                  onOpen={() => onOpen({ action: row.action, outcome: "error" })}
                >
                  <TableCell className="max-md:w-full max-md:max-w-0">
                    <RowOpener>{auditError(row.error_code)}</RowOpener>
                    <span className="block truncate text-secondary text-xs md:hidden">
                      {auditActionLabel(row.action)}
                    </span>
                  </TableCell>
                  <TableCell className="text-secondary max-md:hidden">
                    {auditActionLabel(row.action)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                  <TableCell className="text-right text-secondary tabular-nums">
                    <TimeText value={row.last_seen} />
                  </TableCell>
                </OpenRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      ) : null}
    </div>
  );
}

/** How many rows of a ranking show before it is asked for in full. */
const RANKING_ROWS = 8;

function Ranking({
  name,
  rows,
  onOpen,
}: {
  name: string;
  rows: readonly (AuditCounts & { id: string; label: string })[];
  onOpen: (id: string) => void;
}): ReactElement {
  const [full, setFull] = useState(false);
  const failed = rows.some((row) => row.errors > 0);
  // One row more costs less room than the button that would hide it.
  const shown = full || rows.length <= RANKING_ROWS + 1 ? rows : rows.slice(0, RANKING_ROWS);
  return (
    <div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{name}</TableHead>
            <TableHead className="text-right">次数</TableHead>
            {failed ? <TableHead className="text-right">失败</TableHead> : null}
            <TableHead className="text-right">平均耗时</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((row) => (
            <OpenRow key={row.id} onOpen={() => onOpen(row.id)}>
              <TableCell className="w-full max-w-0">
                <RowOpener>{row.label}</RowOpener>
              </TableCell>
              <TableCell className="text-right tabular-nums">{row.count}</TableCell>
              {failed ? (
                <TableCell className="text-right text-negative tabular-nums">
                  {row.errors || null}
                </TableCell>
              ) : null}
              <TableCell className="text-right text-secondary tabular-nums">
                {formatDuration(row.avg_duration_ms)}
              </TableCell>
            </OpenRow>
          ))}
        </TableBody>
      </Table>
      {shown.length < rows.length ? (
        <Button className="mt-1 text-secondary" onClick={() => setFull(true)} variant="tertiary">
          显示全部 {rows.length} 项
        </Button>
      ) : null}
    </div>
  );
}
