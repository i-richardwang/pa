import type { AuditLogEntry } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactElement, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { formatClockSeconds, formatExactTime } from "#/lib/format_time";
import {
  AUDIT_PAGE_SIZE,
  artifactsQueryOptions,
  boardsQueryOptions,
  certifiedUnitsQueryOptions,
  governanceQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  usersQueryOptions,
} from "#/queries";
import {
  CopyButton,
  EmptyPanel,
  MetaList,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  TimeText,
  OpenRow,
  RowOpener,
} from "#/ui/index";
import {
  auditActionLabel,
  auditContext,
  auditDetail,
  auditError,
  auditRuns,
  auditSubject,
  formatDuration,
} from "./audit_format";

// 成员接口单页上限。
const MEMBER_NAMES = { page_size: 200 };

/** Names of the metrics, views, boards and members entries refer to, as far as the reader sees them. */
function useSubjectTitles(entries: readonly AuditLogEntry[]): ReadonlyMap<string, string> {
  const units = useQuery(certifiedUnitsQueryOptions).data;
  const views = useQuery(officialViewsQueryOptions).data;
  const personal = useQuery(personalMetricsQueryOptions).data;
  const artifacts = useQuery(artifactsQueryOptions).data;
  const boards = useQuery(boardsQueryOptions()).data;
  const aboutMembers = entries.some((entry) => entry.target_id && entry.action.startsWith("user_"));
  const members = useQuery({ ...usersQueryOptions(MEMBER_NAMES), enabled: aboutMembers }).data;
  return useMemo(
    () =>
      new Map([
        ...[units, views, personal, artifacts, boards].flatMap((items) =>
          (items ?? []).map(({ id, title }): [string, string] => [id, title]),
        ),
        ...(members?.users ?? []).map(({ id, name }): [string, string] => [id, name]),
      ]),
    [units, views, personal, artifacts, boards, members],
  );
}

/** Stopping a query is the member's choice, not a fault. */
const failureTone = (code: string | null): string =>
  code === "ABORTED" ? "text-secondary" : "text-negative";

export function AuditEntries({
  entries,
  total,
  offset,
  onOffset,
  filtered,
}: {
  entries: readonly AuditLogEntry[];
  total: number;
  offset: number;
  onOffset: (offset: number) => void;
  filtered: boolean;
}): ReactElement {
  const titles = useSubjectTitles(entries);
  const runs = useMemo(() => auditRuns(entries, titles), [entries, titles]);
  const [opened, setOpened] = useState<AuditLogEntry | null>(null);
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
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-21 md:w-26">时间</TableHead>
            <TableHead className="w-32 max-lg:hidden">成员</TableHead>
            <TableHead className="lg:w-40 xl:w-68">动作</TableHead>
            <TableHead className="max-lg:hidden">对象</TableHead>
            <TableHead className="w-29 md:w-36 xl:w-44">结果</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => {
            const [first] = run;
            if (!first) return null;
            if (run.length === 1)
              return (
                <EntryRow
                  entry={first}
                  key={first.id}
                  onOpen={() => setOpened(first)}
                  titles={titles}
                />
              );
            const expanded = unfolded.has(first.id);
            return (
              <Fragment key={first.id}>
                <EntryRow
                  entry={first}
                  expanded={expanded}
                  onOpen={() => toggle(first.id)}
                  times={run.length}
                  titles={titles}
                />
                {expanded
                  ? run.map((entry) => (
                      <EntryRow
                        entry={entry}
                        key={entry.id}
                        nested
                        onOpen={() => setOpened(entry)}
                        titles={titles}
                      />
                    ))
                  : null}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
      <TablePager offset={offset} onOffset={onOffset} pageSize={AUDIT_PAGE_SIZE} total={total} />
      <Sheet onOpenChange={(open) => !open && setOpened(null)} open={opened !== null}>
        {opened ? <EntrySheet entry={opened} titles={titles} /> : null}
      </Sheet>
    </>
  );
}

/** One entry, or, with `times`, a run of them that reads as one and unfolds into its entries. */
function EntryRow({
  entry,
  titles,
  onOpen,
  times,
  expanded,
  nested = false,
}: {
  entry: AuditLogEntry;
  titles: ReadonlyMap<string, string>;
  onOpen: () => void;
  times?: number;
  expanded?: boolean;
  nested?: boolean;
}): ReactElement {
  const detail = nested ? auditDetail(entry, titles) : null;
  const subject = nested ? detail && { title: detail, known: true } : auditSubject(entry, titles);
  const context = auditContext(entry);
  const failure =
    entry.outcome === "error" ? (
      <span className={failureTone(entry.error_code)}>{auditError(entry.error_code)}</span>
    ) : null;
  return (
    <OpenRow className={nested ? "bg-trans-2 hover:bg-trans-5" : undefined} onOpen={onOpen}>
      <TableCell
        className={cn(
          "text-secondary tabular-nums",
          nested && "pl-5 shadow-[inset_2px_0_0_var(--color-trans-15)]",
        )}
      >
        {nested ? (
          formatClockSeconds(entry.created_at)
        ) : (
          <>
            <TimeText value={entry.created_at} />
            <span className="block truncate text-xs lg:hidden">{entry.user_name}</span>
          </>
        )}
      </TableCell>
      <TableCell className="truncate max-lg:hidden" title={entry.user_email}>
        {nested ? null : entry.user_name}
      </TableCell>
      <TableCell>
        <div className={cn("flex min-w-0 items-center gap-1.5", nested && "pl-3 text-secondary")}>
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
            <span className="truncate text-secondary text-xs max-xl:hidden">{context}</span>
          ) : null}
        </div>
        {subject ? (
          <span className={cn("block truncate text-secondary text-xs lg:hidden", nested && "pl-3")}>
            {subject.title}
          </span>
        ) : null}
      </TableCell>
      <TableCell className="truncate max-lg:hidden" title={subject ? subject.title : undefined}>
        {subject ? (
          <span className={subject.known ? undefined : "text-tertiary"}>{subject.title}</span>
        ) : null}
      </TableCell>
      <TableCell className="whitespace-normal text-balance text-secondary tabular-nums max-md:pr-1 max-md:text-xs">
        {failure ?? (times || entry.row_count === null ? null : `${entry.row_count} 行`)}
      </TableCell>
    </OpenRow>
  );
}

function EntrySheet({
  entry,
  titles,
}: {
  entry: AuditLogEntry;
  titles: ReadonlyMap<string, string>;
}): ReactElement {
  const domains = useQuery(governanceQueryOptions).data?.sensitivity_domain_meta;
  return (
    <SheetPopup className="max-w-md">
      <SheetHeader>
        <SheetTitle>{auditActionLabel(entry.action)}</SheetTitle>
        <SheetDescription>
          {[entry.user_name, entry.user_email].filter(Boolean).join(" · ")}
        </SheetDescription>
      </SheetHeader>
      <SheetPanel className="flex flex-col gap-6">
        <MetaList
          items={[
            { label: "时间", value: formatExactTime(entry.created_at) },
            { label: "来源", value: auditContext(entry) ?? "控制台" },
            { label: "对象", value: auditSubject(entry, titles)?.title },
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
              label: "敏感域",
              value: entry.sensitivity_tags.map((tag) => domains?.[tag]?.title ?? tag).join("、"),
            },
            {
              label: "隐私保护",
              value: entry.suppressed_cell_count
                ? `隐藏了 ${entry.suppressed_cell_count} 个单元格`
                : null,
            },
            {
              label: "观察期",
              value: entry.censored_count ? `${entry.censored_count} 个单元格未满观察期` : null,
            },
          ]}
        />
        <CopyButton
          className="self-start"
          label="复制排查信息"
          value={JSON.stringify(entry, null, 2)}
          variant="secondary"
        />
      </SheetPanel>
    </SheetPopup>
  );
}
