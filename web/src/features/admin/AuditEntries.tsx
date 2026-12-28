import type { AuditLogEntry } from "@pa/server/console-protocol";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactElement, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { formatClockSeconds, formatExactTime } from "#/lib/format_time";
import { AUDIT_PAGE_SIZE } from "#/queries";
import {
  Magpie,
  useOverlayTarget,
  CopyButton,
  EmptyPanel,
  MetaList,
  OpenRow,
  RowOpener,
  ListTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  TimeText,
} from "#/ui/index";
import {
  auditActionLabel,
  auditContext,
  auditCell,
  auditDetail,
  auditError,
  auditMemberLabel,
  auditRuns,
  auditSubject,
  formatAccessedSources,
  formatDuration,
} from "./audit_format";

/** Stopping a query is the member's choice, not a fault. */
const failureTone = (code: string | null): string =>
  code === "ABORTED" ? "text-secondary" : "text-negative";

export function AuditEntries({
  entries,
  sourceTitles,
  total,
  offset,
  onOffset,
  filtered,
}: {
  entries: readonly AuditLogEntry[];
  sourceTitles: Readonly<Record<string, string>>;
  total: number;
  offset: number;
  onOffset: (offset: number) => void;
  filtered: boolean;
}): ReactElement {
  const runs = useMemo(() => auditRuns(entries), [entries]);
  const [opened, setOpened] = useState<AuditLogEntry | null>(null);
  const { shown: entry, onClosed } = useOverlayTarget(opened);
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (id: number) =>
    setUnfolded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  if (entries.length === 0)
    return <EmptyPanel text={filtered ? "没有符合条件的记录" : "这段时间没有记录"} />;
  return (
    <>
      <ListTable stack="record" className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-24 @xl/admin:w-32">时间</TableHead>
            <TableHead className="w-32 @max-3xl/admin:hidden">成员</TableHead>
            <TableHead className="@3xl/admin:w-44 @5xl/admin:w-60">动作</TableHead>
            <TableHead className="@max-3xl/admin:hidden">对象</TableHead>
            <TableHead className="w-20 @lg/admin:w-28 @3xl/admin:w-36">结果</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => {
            const [first] = run;
            if (!first) return null;
            if (run.length === 1)
              return <EntryRow entry={first} key={first.id} onOpen={() => setOpened(first)} />;
            const expanded = unfolded.has(first.id);
            return (
              <Fragment key={first.id}>
                <EntryRow
                  entry={first}
                  expanded={expanded}
                  onOpen={() => toggle(first.id)}
                  times={run.length}
                />
                {expanded
                  ? run.map((entry) => (
                      <EntryRow
                        entry={entry}
                        key={entry.id}
                        nested
                        onOpen={() => setOpened(entry)}
                      />
                    ))
                  : null}
              </Fragment>
            );
          })}
        </TableBody>
      </ListTable>
      <TablePager offset={offset} onOffset={onOffset} pageSize={AUDIT_PAGE_SIZE} total={total} />
      <Magpie.Sheet
        onClosed={onClosed}
        title={entry && auditActionLabel(entry.action)}
        description={
          entry &&
          ([entry.user_name, entry.user_email].filter(Boolean).join(" · ") ||
            auditMemberLabel(entry))
        }
        onOpenChange={(open) => !open && setOpened(null)}
        open={opened !== null}
      >
        {entry ? <EntryDetails entry={entry} sourceTitles={sourceTitles} /> : null}
      </Magpie.Sheet>
    </>
  );
}

/** One entry, or, with `times`, a run of them that reads as one and unfolds into its entries. */
function EntryRow({
  entry,
  onOpen,
  times,
  expanded,
  nested = false,
}: {
  entry: AuditLogEntry;
  onOpen: () => void;
  times?: number;
  expanded?: boolean;
  nested?: boolean;
}): ReactElement {
  const detail = nested ? auditDetail(entry) : null;
  const subject = nested ? detail && { title: detail, known: true } : auditSubject(entry);
  const context = auditContext(entry);
  const failure =
    entry.outcome === "error" ? (
      <span className={failureTone(entry.error_code)}>{auditError(entry.error_code)}</span>
    ) : null;
  return (
    <OpenRow className={nested ? "bg-trough hover:bg-hover" : undefined} onOpen={onOpen}>
      <TableCell
        className={cn(
          "text-secondary text-caption tabular-nums whitespace-normal @max-md/admin:text-xs",
          nested && "bg-selected/30 @xl/admin:pl-5",
        )}
      >
        {nested ? (
          formatClockSeconds(entry.created_at)
        ) : (
          <>
            <TimeText className="shrink-0 text-pretty" value={entry.created_at} />
            <span className="block truncate text-xs @3xl/admin:hidden">
              {auditMemberLabel(entry)}
            </span>
          </>
        )}
      </TableCell>
      <TableCell className="truncate @max-3xl/admin:hidden" title={entry.user_email}>
        {nested ? null : auditMemberLabel(entry)}
      </TableCell>
      <TableCell>
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5",
            nested && "pl-3 text-secondary",
          )}
        >
          <RowOpener expanded={expanded}>{auditActionLabel(entry.action)}</RowOpener>
          {times ? (
            <span className="flex shrink-0 items-center gap-0.5 text-secondary text-xs tabular-nums">
              {times} 次
              <ChevronRightIcon
                aria-hidden="true"
                className={cn(
                  "size-3.5 text-tertiary transition-transform motion-reduce:transition-none",
                  expanded && "rotate-90",
                )}
              />
            </span>
          ) : null}
          {context && !nested ? (
            <span className="truncate text-secondary text-xs" title={context}>
              {context}
            </span>
          ) : null}
        </div>

        {subject ? (
          <span
            className={cn(
              "block wrap-anywhere whitespace-normal text-secondary text-caption @3xl/admin:hidden",
              nested && "pl-3",
            )}
          >
            {subject.title}
          </span>
        ) : null}
      </TableCell>
      <TableCell
        className="truncate @max-3xl/admin:hidden"
        title={subject ? subject.title : undefined}
      >
        {subject ? (
          <span className={subject.known ? undefined : "text-tertiary"}>{subject.title}</span>
        ) : null}
      </TableCell>
      <TableCell className="whitespace-normal text-balance text-secondary tabular-nums @max-xl/admin:pr-1 @max-xl/admin:text-xs">
        {failure ?? (times || entry.row_count === null ? "成功" : `${entry.row_count} 行`)}
      </TableCell>
    </OpenRow>
  );
}

function EntryDetails({
  entry,
  sourceTitles,
}: {
  entry: AuditLogEntry;
  sourceTitles: Readonly<Record<string, string>>;
}): ReactElement {
  return (
    <Magpie.SheetBody>
      <div className="flex flex-col gap-6 wrap-anywhere">
        <MetaList
          items={[
            { label: "时间", value: formatExactTime(entry.created_at) },
            { label: "来源", value: auditContext(entry) ?? "控制台" },
            { label: "对象", value: auditSubject(entry)?.title },
            { label: "下钻单元格", value: auditCell(entry) },
            {
              label: "结果",
              value:
                entry.outcome === "error" ? (
                  <span className={failureTone(entry.error_code)}>
                    {auditError(entry.error_code)}
                  </span>
                ) : entry.row_count === null ? (
                  "成功"
                ) : (
                  `成功，${entry.row_count} 行`
                ),
            },
            {
              label: "耗时",
              value: entry.duration_ms === null ? null : formatDuration(entry.duration_ms),
            },
            {
              label: "访问数据源",
              value: formatAccessedSources(
                entry.accessed_sources,
                (sourceId) =>
                  (Object.hasOwn(sourceTitles, sourceId) ? sourceTitles[sourceId] : undefined) ??
                  sourceId,
              ),
            },
            {
              label: "隐私保护",
              value: entry.suppressed_cell_count
                ? `隐藏了 ${entry.suppressed_cell_count} 个单元格`
                : null,
            },
            {
              label: "观察期",
              value: entry.has_censored_samples ? "已排除未满观察期样本" : null,
            },
          ]}
        />
        <CopyButton
          className="self-start"
          label="复制排查信息"
          value={JSON.stringify(entry, null, 2)}
          variant="secondary"
        />
      </div>
    </Magpie.SheetBody>
  );
}
