import type { AuditFriction } from "@pa/server/console-protocol";
import type { ReactElement } from "react";
import {
  EmptyPanel,
  Magpie,
  Section,
  ListTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TimeText,
} from "#/ui/index";
import { auditActionLabel, auditChannel, isAboutCatalog, missingSubject } from "./audit_format";

type MissingRow = AuditFriction["zero_hit_searches"][number] & {
  /** What was asked for, where the entry kept it. */
  subject?: string;
};

/** What people and agents asked for and did not get, for deciding what to add next. */
export function AuditMissing({
  friction,
  days,
}: {
  friction: AuditFriction;
  days?: number;
}): ReactElement {
  const { empty_queries, zero_hit_searches } = friction;
  const unknown_references = friction.unknown_references.filter((r) => isAboutCatalog(r.action));
  if (!unknown_references.length && !empty_queries.length && !zero_hit_searches.length)
    return <EmptyPanel text={`${days ? `近 ${days} 天` : "这段时间"}没有查找或查询无结果的记录`} />;
  return (
    <div className="flex flex-col gap-7">
      {unknown_references.length > 0 ? (
        <Section title="目录里没有">
          <MissingTable
            rows={unknown_references.map((row) => ({
              ...row,
              subject: missingSubject(row.action, row.target, row.target_title),
            }))}
          />
        </Section>
      ) : null}
      {empty_queries.length > 0 ? (
        <Section title="查了但没有数据">
          <MissingTable
            rows={empty_queries.map((row) => ({
              ...row,
              subject: missingSubject(row.action, row.unit_id, row.unit_title),
            }))}
          />
        </Section>
      ) : null}
      {zero_hit_searches.length > 0 ? (
        <Magpie.Section title="没搜到" description="搜索词可能含个人信息，不作记录。">
          <MissingTable rows={zero_hit_searches} />
        </Magpie.Section>
      ) : null}
    </div>
  );
}

function MissingTable({ rows }: { rows: readonly MissingRow[] }): ReactElement {
  const named = rows.some((row) => row.subject);
  return (
    <ListTable>
      <TableHeader>
        <TableRow>
          <TableHead className="@xl/admin:w-[40%]">{named ? "内容" : "动作"}</TableHead>
          {named ? <TableHead className="@max-xl/admin:hidden">动作</TableHead> : null}
          <TableHead className="@max-xl/admin:hidden">来源</TableHead>
          <TableHead className="text-right">次数</TableHead>
          <TableHead className="text-right @xl/admin:w-36">最近一次</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ action, channel, count, last_seen, subject }, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 不同对象可以显示成同一句话，行本身没有状态
          <TableRow key={i}>
            <TableCell className="max-w-56 @max-xl/admin:w-full @max-xl/admin:max-w-0">
              <span className="block truncate font-book" title={subject}>
                {subject ?? auditActionLabel(action)}
              </span>
              <span className="block truncate text-secondary text-xs @xl/admin:hidden">
                {[subject && auditActionLabel(action), auditChannel(channel)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </TableCell>
            {named ? (
              <TableCell className="text-secondary @max-xl/admin:hidden">
                {auditActionLabel(action)}
              </TableCell>
            ) : null}
            <TableCell className="text-secondary @max-xl/admin:hidden">
              {auditChannel(channel)}
            </TableCell>
            <TableCell className="text-right tabular-nums">{count}</TableCell>
            <TableCell className="text-right text-secondary tabular-nums">
              <TimeText value={last_seen} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </ListTable>
  );
}
