import { useVisitState, useVisitBookmark } from "#/shared/visit_history";
import { encodeCsv } from "@pa/kernel/protocol";
import type { KernelAuditOverview } from "@pa/server/console-protocol";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  CalendarDaysIcon,
  DownloadIcon,
  XIcon,
  UsersRoundIcon,
  MousePointerClickIcon,
  CircleCheckIcon,
} from "lucide-react";
import { type ReactElement, useCallback, useMemo, useRef, useState } from "react";
import { downloadText } from "#/lib/download";
import { AUDIT_PAGE_SIZE, auditEntries, auditQueryOptions, DEFAULT_AUDIT_DAYS } from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Button,
  HeaderTextAction,
  ListControlBar,
  ListToolGroup,
  ListControlCategory,
  ListScrollBody,
  toastManager,
  toastMutationFailure,
  useSetTitlebarActions,
  Segmented,
} from "#/ui/index";
import { AuditEntries } from "./AuditEntries";
import { AuditMissing } from "./AuditMissing";
import { AuditOverview } from "./AuditOverview";
import {
  auditActionLabel,
  auditCsvRows,
  type AuditEntryFilter,
  auditMemberOptions,
} from "./audit_format";
import { PanelProgress } from "./PanelProgress";

const SEGMENTS = [
  { value: "entries", label: "明细" },
  { value: "overview", label: "概览" },
  { value: "missing", label: "没找到的内容" },
] as const;
type Segment = (typeof SEGMENTS)[number]["value"];

const ALL = "";
const DAY_OPTIONS = [7, 30, 90].map((days) => ({ value: String(days), label: `近 ${days} 天` }));
const OUTCOME_OPTIONS = [
  { value: ALL, label: "全部结果" },
  { value: "ok", label: "成功" },
  { value: "error", label: "失败" },
];

/**
 * Who did what in the console, with AI and over MCP, with what outcome; never result contents. Only
 * the entries are filtered: the other segments always cover everything in the time range.
 */
export function AuditUsagePanel(): ReactElement {
  const bookmark = useVisitBookmark("AuditUsagePanel");
  const [segment, setSegment] = useVisitState<Segment>("AuditUsagePanel.segment", "entries");
  const [days, setDays] = useVisitState("AuditUsagePanel.days", DEFAULT_AUDIT_DAYS);
  const [filter, setFilter] = useVisitState<AuditEntryFilter>("AuditUsagePanel.filter", {});
  const [offset, setOffset] = useVisitState("AuditUsagePanel.offset", 0);

  const everything = useQuery({
    ...auditQueryOptions({ days, limit: AUDIT_PAGE_SIZE, offset: 0 }),
    placeholderData: keepPreviousData,
  });
  const filtered = useQuery({
    ...auditQueryOptions({ days, limit: AUDIT_PAGE_SIZE, offset, ...filter }),
    placeholderData: keepPreviousData,
  });
  const shown = segment === "entries" ? filtered : everything;
  const { data, error, isPlaceholderData } = shown;

  function narrow(next: AuditEntryFilter): void {
    setFilter(next);
    setOffset(0);
  }
  function openEntries(next: AuditEntryFilter): void {
    narrow(next);
    setSegment("entries");
  }

  return (
    <>
      {segment === "entries" ? (
        <ExportAction
          days={days}
          disabled={!data?.recent_total || isPlaceholderData || !!error}
          filter={filter}
        />
      ) : null}
      <ListControlBar
        left={
          <>
            <Segmented
              className="self-center"
              aria-label="使用记录视图"
              size="md"
              value={segment}
              onValueChange={setSegment}
              options={SEGMENTS}
            />
            {segment === "entries" ? (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-1 @max-2xl/admin:order-last @max-2xl/admin:basis-full @max-2xl/admin:justify-start">
                <EntryFilters
                  everything={everything.data}
                  filter={filter}
                  onFilter={narrow}
                  within={filtered.data}
                />
              </div>
            ) : null}
            <div className="ml-auto">
              <ListToolGroup variant="quiet" label="查询时段">
                <ListControlCategory
                  icon={<CalendarDaysIcon />}
                  aria-label="时间范围"
                  onValueChange={(next) => {
                    setDays(Number(next));
                    setOffset(0);
                  }}
                  options={DAY_OPTIONS}
                  value={String(days)}
                />
              </ListToolGroup>
            </div>
          </>
        }
      />
      <ListScrollBody
        bookmark={bookmark}
        key={segment}
        resetKey={isPlaceholderData ? undefined : JSON.stringify([days, filter])}
      >
        {isPlaceholderData ? <PanelProgress updating /> : null}
        {error ? (
          <div className="mb-4">
            <LoadFailure error={error} retry={() => void shown.refetch()} />
          </div>
        ) : null}
        {data ? (
          <div
            aria-busy={isPlaceholderData}
            inert={isPlaceholderData}
            className={isPlaceholderData ? "pa-refreshing" : undefined}
          >
            {segment === "entries" ? (
              <AuditEntries
                entries={data.recent}
                filtered={Object.values(filter).some(Boolean)}
                offset={offset}
                onOffset={setOffset}
                sourceTitles={data.source_titles}
                total={data.recent_total}
              />
            ) : segment === "overview" ? (
              <AuditOverview data={data} onOpen={openEntries} />
            ) : (
              <AuditMissing days={isPlaceholderData ? undefined : days} friction={data.friction} />
            )}
          </div>
        ) : error ? null : (
          <PanelProgress />
        )}
      </ListScrollBody>
    </>
  );
}

function EntryFilters({
  filter,
  onFilter,
  within,
  everything,
}: {
  filter: AuditEntryFilter;
  onFilter: (next: AuditEntryFilter) => void;
  within: KernelAuditOverview | undefined;
  everything: KernelAuditOverview | undefined;
}): ReactElement {
  const member = useRef<HTMLButtonElement>(null);
  // Reading named records can be filtered for even when nobody did, to confirm exactly that.
  const actions = new Set(["inspect_records", ...(within?.by_action ?? []).map((r) => r.action)]);
  if (filter.action) actions.add(filter.action);
  const members = auditMemberOptions(
    within?.by_user ?? [],
    everything?.by_user ?? [],
    filter.user_id,
  );
  return (
    <ListToolGroup variant="quiet" label="记录筛选">
      {filter.action || filter.user_id || filter.outcome ? (
        <Button
          aria-label="清除筛选"
          onClick={() => {
            member.current?.focus();
            onFilter({});
          }}
          size="icon"
          variant="tertiary"
          title="清除筛选"
        >
          <XIcon aria-hidden="true" />
        </Button>
      ) : null}
      <ListControlCategory
        ref={member}
        aria-label="成员"
        active={!!filter.user_id}
        icon={<UsersRoundIcon />}
        onValueChange={(next) => onFilter({ ...filter, user_id: next || undefined })}
        options={[{ value: ALL, label: "全部成员" }, ...members]}
        value={filter.user_id ?? ALL}
      />
      <ListControlCategory
        aria-label="动作"
        active={!!filter.action}
        icon={<MousePointerClickIcon />}
        onValueChange={(next) => onFilter({ ...filter, action: next || undefined })}
        options={[
          { value: ALL, label: "全部动作" },
          ...[...actions].map((action) => ({ value: action, label: auditActionLabel(action) })),
        ]}
        value={filter.action ?? ALL}
      />
      <ListControlCategory
        aria-label="结果"
        active={!!filter.outcome}
        icon={<CircleCheckIcon />}
        onValueChange={(next) =>
          onFilter({ ...filter, outcome: next === "ok" || next === "error" ? next : undefined })
        }
        options={OUTCOME_OPTIONS}
        value={filter.outcome ?? ALL}
      />
    </ListToolGroup>
  );
}

/** Publishes the CSV export of the entries as filtered to the title bar. */
function ExportAction({
  days,
  filter,
  disabled,
}: {
  days: number;
  filter: AuditEntryFilter;
  disabled: boolean;
}): null {
  const [exporting, setExporting] = useState(false);
  const run = useCallback(async () => {
    setExporting(true);
    try {
      const exported = await auditEntries({ days, ...filter });
      const { source_titles } = exported;
      downloadText(
        "使用记录.csv",
        encodeCsv(
          auditCsvRows(
            exported.entries,
            (id) => (Object.hasOwn(source_titles, id) ? source_titles[id] : undefined) ?? id,
          ),
        ),
        "text/csv;charset=utf-8",
      );
      if (exported.truncated)
        toastManager.add({
          type: "warning",
          title: `仅导出最近 ${exported.entries.length} 条，共 ${exported.total} 条`,
          description: "缩小时间范围或筛选条件后可分批导出。",
        });
    } catch (reason) {
      toastMutationFailure("导出使用记录失败", reason);
    } finally {
      setExporting(false);
    }
  }, [days, filter]);
  useSetTitlebarActions(
    useMemo(
      () => (
        <HeaderTextAction
          icon={<DownloadIcon />}
          disabled={disabled}
          loading={exporting}
          onClick={() => void run()}
        >
          导出 CSV
        </HeaderTextAction>
      ),
      [disabled, exporting, run],
    ),
  );
  return null;
}
