import { type DrillCell, LoadingMark } from "@pa/result-view";
import type { RecordsPage } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { FileSearchIcon, XIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { inspectRecordsQueryOptions } from "#/queries";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  EmptyPanel,
  Frame,
  ListControlSearch,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetSection,
  SheetTitle,
  SortableHead,
  type SortState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
} from "#/ui/index";

const PAGE_SIZE = 25;

export type BoardRecordRequest = {
  runId: string;
  tileName: string;
  cell: DrillCell;
  expectedAsOf: string;
};

function useDebouncedValue(value: string, delayMs = 250): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function BoardRecordSheet({
  request,
  onClose,
}: {
  request: BoardRecordRequest | null;
  onClose: () => void;
}): ReactElement {
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim());
  const [sort, setSort] = useState<SortState<string>>(null);
  const [offset, setOffset] = useState(0);
  const [detailRow, setDetailRow] = useState<RecordsPage["rows"][number] | null>(null);

  const requestKey = request
    ? `${request.runId}|${request.cell.column}|${request.cell.bucket_idx}|${JSON.stringify(request.cell.cell_coordinates)}`
    : "";

  useEffect(() => {
    if (!requestKey) return;
    setSearch("");
    setSort(null);
    setOffset(0);
    setDetailRow(null);
  }, [requestKey]);

  const recordsQuery = useQuery(
    inspectRecordsQueryOptions(
      request
        ? {
            run_id: request.runId,
            column: request.cell.column,
            ...(request.cell.metric !== undefined ? { metric: request.cell.metric } : {}),
            bucket_idx: request.cell.bucket_idx,
            cell_coordinates: request.cell.cell_coordinates,
            ...(request.cell.summary ? { summary: true } : {}),
            expected_as_of: request.expectedAsOf,
            ...(debouncedSearch ? { search: debouncedSearch } : {}),
            ...(sort ? { sort: { member: sort.key, direction: sort.dir } } : {}),
            offset,
            limit: PAGE_SIZE,
          }
        : null,
    ),
  );

  const page = recordsQuery.data;
  const fields = page?.fields ?? [];
  const rows = page?.rows ?? [];
  const error = errorText(recordsQuery.error);

  const keyedRows = useMemo(() => {
    const seen = new Map<string, number>();
    return rows.map((row) => {
      const signature = fields
        .map((field) => `${field.member}=${String(row[field.member] ?? "")}`)
        .join("\u001f");
      const count = (seen.get(signature) ?? 0) + 1;
      seen.set(signature, count);
      return { key: `${offset}:${signature}:${count}`, row };
    });
  }, [rows, fields, offset]);

  function handleSortToggle(member: string): void {
    setSort((current) =>
      current?.key === member
        ? { key: member, dir: current.dir === "asc" ? "desc" : "asc" }
        : { key: member, dir: "asc" },
    );
    setOffset(0);
    setDetailRow(null);
  }

  function handleSearchChange(next: string): void {
    setSearch(next);
    setOffset(0);
    setDetailRow(null);
  }

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open={request !== null}
    >
      <SheetPopup className="max-w-3xl" side="right">
        <SheetHeader>
          <SheetTitle>{page?.title ?? request?.tileName ?? "构成明细"}</SheetTitle>
          <SheetDescription>
            {page
              ? `${page.period_label} · 共 ${page.total_matched} 条 · 数据截至 ${page.data_as_of}`
              : request
                ? `数据截至 ${request.expectedAsOf}`
                : ""}
          </SheetDescription>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-4">
          {page?.data_changed ? (
            <Alert variant="warning">
              <AlertTitle>数据版本已更新</AlertTitle>
              <AlertDescription>
                当前明细截至 {page.data_as_of}，与打开看板时的 {request?.expectedAsOf} 不同。
              </AlertDescription>
            </Alert>
          ) : null}

          {page?.truncated ? (
            <Alert variant="warning">
              <AlertTitle>明细已截断</AlertTitle>
              <AlertDescription>符合条件的记录超过展示上限，请使用搜索缩小范围。</AlertDescription>
            </Alert>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <ListControlSearch
              aria-label="搜索构成记录"
              onValueChange={handleSearchChange}
              placeholder="搜索记录…"
              value={search}
            />
            {page?.description ? <p className="text-pa-muted text-xs">{page.description}</p> : null}
          </div>

          {error ? (
            <Alert variant="error">
              <AlertTitle>无法读取构成记录</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : recordsQuery.isPending && !page ? (
            <div className="py-12">
              <LoadingMark label="正在读取构成记录…" size="small" />
            </div>
          ) : rows.length === 0 ? (
            <EmptyPanel
              description={
                debouncedSearch ? "换个搜索词试试。" : "当前单元格没有可展示的明细记录。"
              }
              icon={<FileSearchIcon aria-hidden="true" />}
              text="暂无构成记录"
            />
          ) : (
            <Frame>
              <Table>
                <TableHeader>
                  <TableRow>
                    {fields.map((field) => (
                      <SortableHead
                        k={field.member}
                        key={field.member}
                        label={field.title}
                        onToggle={handleSortToggle}
                        sort={sort}
                      />
                    ))}
                    <TableHead className="w-16 text-right">详情</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {keyedRows.map(({ key, row }) => (
                    <TableRow key={key}>
                      {fields.map((field) => (
                        <TableCell className="tabular-nums" key={field.member}>
                          {row[field.member] == null ? "—" : String(row[field.member])}
                        </TableCell>
                      ))}
                      <TableCell className="text-right">
                        <Button onClick={() => setDetailRow(row)} size="compact" variant="subtle">
                          查看
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {page ? (
                <TablePager
                  offset={offset}
                  onOffset={(nextOffset) => {
                    setOffset(nextOffset);
                    setDetailRow(null);
                  }}
                  pageSize={PAGE_SIZE}
                  total={page.total_matched}
                />
              ) : null}
            </Frame>
          )}

          {detailRow ? (
            <SheetSection
              action={
                <Button
                  aria-label="收起记录详情"
                  onClick={() => setDetailRow(null)}
                  size="icon-xs"
                  variant="subtle"
                >
                  <XIcon aria-hidden="true" />
                </Button>
              }
              title="记录详情"
            >
              <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
                {fields.map((field) => (
                  <div className="min-w-0" key={field.member}>
                    <dt className="text-pa-muted text-xs">{field.title}</dt>
                    <dd className="mt-0.5 break-words text-pa-fg text-sm tabular-nums">
                      {detailRow[field.member] == null ? "—" : String(detailRow[field.member])}
                    </dd>
                  </div>
                ))}
              </dl>
            </SheetSection>
          ) : null}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}
