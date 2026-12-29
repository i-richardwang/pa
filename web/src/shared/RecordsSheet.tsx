import {
  columnDrilldown,
  dotted,
  formatMeasureValue,
  HIDDEN_LABEL,
  periodText,
  type CrystalBoxPayload,
  type Scalar,
} from "@pa/kernel/protocol";
import type { DrilldownPage } from "@pa/server/console-protocol";
import { type CrystalDrillCell, LoadingMark, RecordConditions, recordLabel } from "@pa/result-view";
import { ChevronLeftIcon, ChevronRightIcon, Columns3Icon } from "lucide-react";
import { type ReactElement, type RefObject, useEffect, useRef, useState } from "react";
import { matches } from "#/shared/catalog";
import { cn } from "#/lib/cn";
import { fetchDrilldownRecords } from "#/queries";
import {
  Button,
  CheckboxField,
  EmptyPanel,
  Hint,
  Input,
  ScrollArea,
  PopoverRoot,
  PopoverPopup,
  PopoverTrigger,
  SearchInput,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SortableHead,
  type SortState,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "#/ui/index";

import { LoadFailure } from "./LoadFailure";

const PAGE_SIZE = 50;

export type DrillTarget = { payload: CrystalBoxPayload; cell: CrystalDrillCell };
type DrilldownFetcher = typeof fetchDrilldownRecords;

function display(value: Scalar | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

export function drillContextLabel({ payload, cell }: DrillTarget): string {
  const column = payload.columns.find((c) => c.key === cell.measure);
  const row = cell.row === "overall" ? payload.overall_row : payload.rows[cell.row];
  if (!column) return payload.title;
  const value = row?.[cell.measure];
  return dotted([
    column.title,
    value?.suppressed ? HIDDEN_LABEL : formatMeasureValue(value?.value ?? null, column),
  ]);
}

/**
 * Real-name records behind one aggregate cell. They travel only over the console's own RPC and
 * live strictly in component-local state — never cached in TanStack Query or forwarded to agents.
 */
export function RecordsSheet({
  target: current,
  onClose,
  fetchRecords,
}: {
  target: DrillTarget | null;
  onClose: () => void;
  fetchRecords?: DrilldownFetcher;
}): ReactElement {
  // Retain only a user-dismissed view. Invalidating the card drops its rows immediately.
  const [leaving, setLeaving] = useState<DrillTarget | null>(null);
  if (current && leaving) setLeaving(null);
  const target = current ?? leaving;
  return (
    <Sheet
      open={current != null}
      onOpenChange={(open) => {
        if (!open) {
          setLeaving(current);
          onClose();
        }
      }}
      onClosed={() => setLeaving(null)}
      header={
        target && (
          <SheetHeader className="max-sm:px-4">
            <div className="flex flex-wrap items-baseline gap-x-2 pr-8">
              <SheetTitle className="pe-0">
                {recordLabel(columnDrilldown(target.payload, target.cell.measure))}
              </SheetTitle>
              <SheetDescription className="wrap-anywhere tabular-nums">
                {drillContextLabel(target)}
              </SheetDescription>
            </div>
            {target.payload.run_facts && (
              <RecordConditions payload={target.payload} measure={target.cell.measure} />
            )}
          </SheetHeader>
        )
      }
    >
      {target && (
        <RecordsView target={target} fetchRecords={fetchRecords} active={current != null} />
      )}
    </Sheet>
  );
}

type RecordsViewProps = {
  target: DrillTarget;
  inline?: boolean;
  active?: boolean;
  fetchRecords?: DrilldownFetcher;
};

export function RecordsView(props: RecordsViewProps): ReactElement {
  const { payload, cell } = props.target;
  return <RecordsBody key={JSON.stringify([payload.run_id, cell.measure, cell.row])} {...props} />;
}

function RecordsBody({
  target,
  inline = false,
  active = true,
  fetchRecords = fetchDrilldownRecords,
}: RecordsViewProps): ReactElement {
  // The count and sort arrow describe the rows on screen, even during the next request.
  const [result, setResult] = useState<{
    page: DrilldownPage;
    term: string;
    sort: SortState<string>;
  } | null>(null);
  const page = result?.page;
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState<SortState<string>>(null);
  useEffect(() => {
    if (!active || search.trim() === term) return;
    const timer = setTimeout(() => {
      setOffset(0);
      setTerm(search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [active, search, term]);
  const seqRef = useRef(0);

  const runId = target.payload.run_id;
  const { row, measure } = target.cell;
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 只用于重新请求同一页
  useEffect(() => {
    if (!active) return;
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setLoading(true);
    setFetchError(null);
    void fetchRecords(
      {
        run_id: runId,
        row,
        measure,
        offset,
        ...(sort && { sort_by: sort.key, sort_dir: sort.dir }),
        ...(term && { search: term }),
        limit: PAGE_SIZE,
      },
      controller.signal,
    ).then(
      (nextPage) => {
        if (seqRef.current !== seq || controller.signal.aborted) return;
        setResult({ page: nextPage, term, sort });
        setLoading(false);
      },
      (reason: unknown) => {
        if (seqRef.current !== seq || controller.signal.aborted) return;
        setResult(null);
        setFetchError(reason);
        setLoading(false);
      },
    );
    return () => {
      seqRef.current += 1;
      controller.abort();
    };
  }, [active, runId, measure, row, offset, fetchRecords, sort, term, attempt]);

  // Another page starts from its first row; the columns the reader scrolled to stay in view.
  const scroller = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以换页为时机
  useEffect(() => {
    scroller.current?.querySelector("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
  }, [page]);

  const columns = page?.columns ?? [];
  const chosen = columns.filter((c) => (selected ? selected.has(c.key) : c.recommended));
  const visible = chosen.length ? chosen : columns;
  const padding = inline ? "px-3 @xs/exhibit:px-4" : "px-4 sm:px-6";
  const updating = loading || search.trim() !== term;
  const changingQuery =
    result && (result.term !== search.trim() || result.term !== term || result.sort !== sort);

  function selectFields(next: Set<string> | null) {
    if (
      sort &&
      !(next ? next.has(sort.key) : columns.find((c) => c.key === sort.key)?.recommended)
    ) {
      setSort(null);
      setOffset(0);
    }
    setSelected(next);
  }

  const scope =
    page &&
    dotted(
      [
        page.clock_label
          ? periodText(page.clock_label)
          : !inline && target.payload.meta?.clock_points.length === 1
            ? periodText(target.payload.meta.clock_points[0]!)
            : undefined,
        (page.scope === "overall" || (!inline && !page.coordinates.length)) && "整体",
        ...page.coordinates.map(
          (c) => `${c.title} ${c.value === null ? "未分类" : display(c.value)}`,
        ),
      ].filter(Boolean),
    );
  return (
    <>
      {page && (scope || !page.unique_entity || (!inline && page.kind === "denominator")) && (
        <div className={cn("shrink-0 space-y-0.5 pb-2 text-secondary text-xs", padding)}>
          {scope && <p className="text-primary">{scope}</p>}
          {!inline && page.kind === "denominator" && <Hint>分母队列构成记录</Hint>}
          {!page.unique_entity && <Hint>参与计算的原始记录（同一主体可能对应多条记录）</Hint>}
        </div>
      )}
      <div
        className={cn("flex min-h-0 flex-col gap-2 pt-1", !inline && "flex-1", padding)}
        data-slot={inline ? undefined : "sheet-panel"}
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <Hint>AI 看不到明细，每次查阅都会记入审计日志。</Hint>
          <div className="flex min-w-0 max-w-full flex-auto items-center justify-end gap-2">
            <div className="min-w-0 max-w-60 flex-auto">
              <SearchInput
                ref={searchInput}
                placeholder="搜索明细"
                aria-description="搜索所有已授权字段的值，包括未显示的列"
                searching={updating && !!page && result?.term !== search.trim()}
                aria-label="搜索明细"
                onValueChange={(value) => setSearch(value.slice(0, 100))}
                value={search}
              />
            </div>
            {columns.length > 1 && (
              <FieldPicker columns={columns} visible={visible} onChange={selectFields} />
            )}
          </div>
        </div>
        {fetchError ? (
          <LoadFailure error={fetchError} retry={() => setAttempt(attempt + 1)} />
        ) : !page ? (
          <LoadingMark label="正在读取明细" className="py-16" />
        ) : page.rows.length === 0 ? (
          result.term ? (
            <EmptyPanel
              action={
                <Button
                  onClick={() => {
                    searchInput.current?.focus();
                    setSearch("");
                  }}
                  variant="secondary"
                >
                  清空搜索
                </Button>
              }
              text={`没有匹配「${result.term}」的记录`}
            />
          ) : (
            <EmptyPanel text="这个数字没有可查看的记录" />
          )
        ) : (
          <RecordsTable
            columns={visible}
            inline={inline}
            busy={updating}
            scroller={scroller}
            onSort={(next) => {
              setOffset(0);
              setSort(next);
            }}
            page={page}
            sort={result.sort}
          />
        )}
      </div>
      {page && !fetchError ? (
        <RecordsFooter
          padding={padding}
          searched={!!result.term}
          updating={updating}
          onOffset={changingQuery ? undefined : setOffset}
          page={page}
        />
      ) : null}
    </>
  );
}

function FieldPicker({
  columns,
  visible,
  onChange,
}: {
  columns: DrilldownPage["columns"];
  visible: DrilldownPage["columns"];
  onChange: (fields: Set<string> | null) => void;
}) {
  const selected = new Set(visible.map((c) => c.key));
  const [query, setQuery] = useState("");
  const filtered = columns.filter((column) => matches(query, column.title));
  return (
    <PopoverRoot
      onOpenChange={(open) => {
        if (open) setQuery("");
      }}
    >
      <PopoverTrigger render={<Button variant="tertiary" size="xs" />}>
        <Columns3Icon aria-hidden="true" className="size-3.5" />
        调整字段
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        aria-label="显示字段"
        className="flex w-64 flex-col gap-2 overflow-hidden p-3"
      >
        <div className="flex items-center justify-between">
          <span className="text-secondary text-xs">
            显示字段 · {visible.length} / {columns.length}
          </span>
          <Button size="xs" variant="tertiary" onClick={() => onChange(null)}>
            恢复默认
          </Button>
        </div>
        {columns.length > 10 && (
          <SearchInput
            aria-label="搜索可显示的字段"
            placeholder="搜索字段"
            value={query}
            onValueChange={setQuery}
          />
        )}
        <ScrollArea
          scrollFade
          className={cn(
            "-mx-1 w-auto max-h-[min(45dvh,18rem)]",
            columns.length > 10 ? "h-[min(45dvh,18rem)]" : "h-auto",
          )}
        >
          <div className="flex flex-col text-caption px-1 py-0.5">
            {!filtered.length && (
              <p className="py-4 text-center text-secondary" role="status">
                没有匹配的字段
              </p>
            )}
            {filtered.map(({ key, title }) => (
              <CheckboxField
                className="min-h-8 pointer-coarse:min-h-10 [&>label]:flex-1 [&>label]:py-1.5 pointer-coarse:[&>label]:py-2.5 [&>label]:wrap-anywhere"
                key={key}
                label={title}
                checked={selected.has(key)}
                disabled={selected.size === 1 && selected.has(key)}
                onCheckedChange={(checked) => {
                  const next = new Set(selected);
                  if (checked) next.add(key);
                  else next.delete(key);
                  onChange(next);
                }}
              />
            ))}
          </div>
        </ScrollArea>
      </PopoverPopup>
    </PopoverRoot>
  );
}

function RecordsTable({
  page,
  columns,
  inline,
  busy,
  sort,
  onSort,
  scroller,
}: {
  page: DrilldownPage;
  columns: DrilldownPage["columns"];
  inline: boolean;
  busy: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  sort: SortState<string>;
  onSort: (sort: SortState<string>) => void;
}): ReactElement {
  return (
    <ScrollArea
      aria-busy={busy}
      className={cn(
        "pa-frozen-table",
        inline && "h-auto max-h-[min(20rem,45dvh)]",
        busy && "pa-refreshing",
      )}
      clampContentMinWidth={false}
      ref={scroller}
    >
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <SortableHead
                className={cn(column.scalar === "number" && "[&_button]:justify-end")}
                k={column.key}
                key={column.key}
                label={column.title}
                onToggle={(key) =>
                  onSort({ key, dir: sort?.key === key && sort.dir === "asc" ? "desc" : "asc" })
                }
                sort={sort}
              />
            ))}
          </TableRow>
        </TableHeader>
        <TableBody className="text-xs">
          {[...page.rows.entries()].map(([position, row]) => (
            <TableRow className="hover:bg-transparent" key={page.offset + position}>
              {columns.map((column) => (
                <TableCell
                  className={cn("py-2.5 tabular-nums", column.scalar === "number" && "text-right")}
                  key={column.key}
                >
                  {display(row[column.key])}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ScrollArea>
  );
}

/**
 * Paging stays usable while a page loads, since asking twice asks for the same page; a control
 * that went away or was disabled meanwhile would drop the keyboard's place.
 */
function RecordsFooter({
  padding,
  searched,
  updating,
  page,
  onOffset,
}: {
  page: DrilldownPage;
  padding: string;
  searched: boolean;
  updating: boolean;
  onOffset?: (offset: number) => void;
}): ReactElement {
  const pages = Math.max(Math.ceil(page.total_matched / page.limit), 1);
  const current = Math.floor(page.offset / page.limit) + 1;
  const number = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (number.current) number.current.value = String(current);
  }, [current]);

  function jump(field: HTMLInputElement): void {
    const asked = Math.min(Math.max(Math.trunc(Number(field.value)) || current, 1), pages);
    field.value = String(asked);
    if (asked !== current) onOffset?.((asked - 1) * page.limit);
  }

  return (
    <footer
      className={cn(
        "flex min-h-13 pointer-coarse:min-h-14 shrink-0 items-center justify-between gap-2 border-trans-10 border-t-0.5 py-2 text-secondary text-xs tabular-nums",
        padding,
      )}
    >
      <span role="status" className="min-w-0 text-pretty" title={page.publication_version}>
        {updating ? (
          "正在更新…"
        ) : (
          <>
            {searched && (
              <>
                <span className="inline-block">
                  匹配 {page.total_matched.toLocaleString("zh-CN")} 条
                </span>{" "}
              </>
            )}
            <span className="inline-block">共 {page.total_records.toLocaleString("zh-CN")} 条</span>
          </>
        )}
      </span>
      {pages > 1 ? (
        <div className="-mr-2 flex shrink-0 items-center gap-1">
          <Button
            aria-label="上一页"
            disabled={page.offset === 0}
            unavailable={!onOffset}
            onClick={() => onOffset?.(Math.max(0, page.offset - page.limit))}
            size="icon-sm"
            variant="tertiary"
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              const field = event.currentTarget.elements.namedItem("page");
              if (field instanceof HTMLInputElement) jump(field);
            }}
          >
            <Input
              aria-label="跳至页码"
              className="w-12 [&_input]:text-center"
              defaultValue={current}
              inputMode="numeric"
              name="page"
              readOnly={!onOffset}
              onBlur={(event) => jump(event.currentTarget as HTMLInputElement)}
              ref={number}
              size="sm"
            />
            <span>/ {pages} 页</span>
          </form>
          <Button
            aria-label="下一页"
            disabled={!page.has_more}
            unavailable={!onOffset}
            onClick={() => onOffset?.(page.offset + page.limit)}
            size="icon-sm"
            variant="tertiary"
          >
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </footer>
  );
}
