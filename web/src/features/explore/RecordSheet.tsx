import { dimensionDisplayTitle, metricDisplayTitle } from "#/lib/query_history";
import {
  buildLabelColumnMap,
  type DrilldownTarget,
  formatBucketLabels,
  LoadingMark,
  periodLabel,
  resolveDimensionDisplay,
} from "@pa/result-view";
import type { CatalogDto, QueryResult, RecordsPage, ResultRow } from "@pa/semantic";
import { FileSearchIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getErrorMessage } from "#/lib/errors";
import { useInspectRecordsMutation } from "#/queries";
import {
  Alert,
  AlertDescription,
  Button,
  EchoPill,
  EmptyPanel,
  ListControlSearch,
  OverlayCloseButton,
  Sheet,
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
  Titlebar,
} from "#/ui/index";
import { canonicalSerialize } from "./draft";

const PAGE_SIZE = 50;

type CoordinateDisplay = {
  metricTitle: string;
  dimensions: { title: string; value: string }[];
  timeLabel: string;
};

function resolveCoordinateDisplay(
  target: DrilldownTarget,
  result: QueryResult,
  catalog?: CatalogDto,
  recordsPeriodLabel?: string,
): CoordinateDisplay {
  const col = result.columns.find((c) => c.key === target.columnKey);
  const metricTitle =
    col?.title ?? (target.metric ? metricDisplayTitle(catalog, target.metric) : "指标");

  const labelMap = buildLabelColumnMap(result);
  const sourceRow = target.rowIndex >= 0 ? result.rows[target.rowIndex] : undefined;

  const dimensions: { title: string; value: string }[] = [];
  if (target.summary) {
    dimensions.push({ title: "汇总范围", value: "总计" });
  } else {
    for (const [dimKey, rawVal] of Object.entries(target.dimensions)) {
      const dimCol = result.columns.find((c) => c.key === dimKey);
      const title = dimCol?.title ?? dimensionDisplayTitle(catalog, dimKey);
      let displayVal: string;
      if (sourceRow) {
        displayVal = resolveDimensionDisplay(sourceRow, dimKey, labelMap.get(dimKey)).label;
      } else if (rawVal === null || rawVal === undefined || rawVal === "") {
        displayVal = "空";
      } else {
        displayVal = String(rawVal);
      }
      dimensions.push({ title, value: displayVal });
    }
  }

  let timeLabel = recordsPeriodLabel ?? "";
  if (!timeLabel && target.period) {
    timeLabel = target.period.label ?? periodLabel(target.period);
  }
  if (!timeLabel && target.bucketIdx !== undefined) {
    const labels = formatBucketLabels(result.metadata.buckets);
    timeLabel = labels[target.bucketIdx] ?? "";
  }
  if (!timeLabel) {
    timeLabel = result.metadata.as_of_month;
  }

  return { metricTitle, dimensions, timeLabel };
}

function cellText(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function CoordinateBar({ display }: { display: CoordinateDisplay }): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="records-coordinate-bar">
      <EchoPill label={display.metricTitle} tone="strong" />
      {display.dimensions.map((dimension) => (
        <EchoPill
          key={`${dimension.title}:${dimension.value}`}
          label={`${dimension.title}：${dimension.value}`}
          tone="muted"
        />
      ))}
      <EchoPill label={display.timeLabel} tone="muted" />
    </div>
  );
}

function RecordDetailSheet({
  open,
  onOpenChange,
  title,
  fields,
  row,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  fields: RecordsPage["fields"];
  row: ResultRow | null;
}): React.ReactElement {
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetPopup className="max-w-lg">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <SheetPanel>
          <SheetSection title="记录明细字段">
            <dl className="space-y-3 text-sm">
              {fields.map((field) => (
                <div className="flex flex-col gap-0.5" key={field.member}>
                  <dt className="text-pa-muted text-xs">{field.title}</dt>
                  <dd className="break-words font-medium text-pa-fg">
                    {cellText(row?.[field.member])}
                  </dd>
                </div>
              ))}
            </dl>
          </SheetSection>
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}

export function RecordSheet({
  target,
  runId,
  result,
  catalog,
  onClose,
}: {
  target: DrilldownTarget | null;
  runId: string | undefined;
  result: QueryResult | undefined;
  catalog?: CatalogDto;
  onClose: () => void;
}): React.ReactElement {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<SortState<string>>(null);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<RecordsPage | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedRow, setSelectedRow] = useState<ResultRow | null>(null);

  const inspectMutation = useInspectRecordsMutation();
  const mutateRef = useRef(inspectMutation.mutateAsync);
  mutateRef.current = inspectMutation.mutateAsync;

  const targetKey = useMemo(
    () => (target && runId ? canonicalSerialize({ runId, target }) : null),
    [target, runId],
  );

  const prevTargetKeyRef = useRef<string | null>(targetKey);
  useEffect(() => {
    if (prevTargetKeyRef.current === targetKey) return;
    prevTargetKeyRef.current = targetKey;
    setSearchInput("");
    setDebouncedSearch("");
    setSort(null);
    setOffset(0);
    setData(null);
    setErrorMessage(null);
    setSelectedRow(null);
  }, [targetKey]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!target || !runId) return;
    let cancelled = false;
    setLoading(true);
    setErrorMessage(null);

    void mutateRef
      .current({
        run_id: runId,
        column: target.columnKey,
        ...(target.metric ? { metric: target.metric } : {}),
        cell_coordinates: target.dimensions,
        bucket_idx: target.bucketIdx ?? 0,
        ...(target.summary ? { summary: true } : {}),
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
        ...(sort ? { sort: { member: sort.key, direction: sort.dir } } : {}),
        offset,
        limit: PAGE_SIZE,
      })
      .then((page) => {
        if (!cancelled) setData(page);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setErrorMessage(getErrorMessage(reason, "读取构成记录失败"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target, runId, debouncedSearch, sort, offset]);

  const display = useMemo(() => {
    if (!target || !result) return null;
    return resolveCoordinateDisplay(target, result, catalog, data?.period_label);
  }, [target, result, catalog, data?.period_label]);

  const handleToggleSort = (member: string) => {
    setOffset(0);
    setSort((prev) =>
      prev?.key === member
        ? { key: member, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key: member, dir: "asc" },
    );
  };

  const fields = data?.fields ?? [];
  const rows = data?.rows ?? [];

  return (
    <>
      <Sheet onOpenChange={(open) => !open && onClose()} open={target !== null}>
        <SheetPopup className="max-w-4xl" showCloseButton={false} side="right">
          <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
            <Titlebar align="between" as="div" className="border-pa-line border-b pr-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <SheetTitle className="truncate font-medium text-sm">
                  {data?.title ?? "构成记录"}
                </SheetTitle>
                {data ? (
                  <span className="shrink-0 text-pa-muted text-xs tabular-nums">
                    共 {data.total_matched} 条 · 数据截至 {data.data_as_of}
                  </span>
                ) : null}
              </div>
              <OverlayCloseButton aria-label="关闭构成记录" onClick={onClose}>
                <XIcon aria-hidden="true" />
              </OverlayCloseButton>
            </Titlebar>

            <div className="flex shrink-0 flex-col gap-3 border-pa-line border-b px-6 py-4">
              {display ? <CoordinateBar display={display} /> : null}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ListControlSearch
                  aria-label="搜索构成记录"
                  onValueChange={(next) => {
                    setSearchInput(next);
                    setOffset(0);
                  }}
                  placeholder="搜索记录关键字"
                  value={searchInput}
                />
                {data?.description ? (
                  <span className="truncate text-pa-muted text-xs">{data.description}</span>
                ) : null}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              {data?.data_changed ? (
                <Alert className="mb-3" variant="warning">
                  <AlertDescription>
                    结果生成后数据已更新，以下记录按最新数据重新计算
                    {data.expected_as_of ? `（原结果截至 ${data.expected_as_of}）` : ""}。
                  </AlertDescription>
                </Alert>
              ) : null}

              {data?.truncated ? (
                <Alert className="mb-3" variant="warning">
                  <AlertDescription>
                    记录数量超过单次查看上限；请返回添加筛选条件缩小范围后再查看。
                  </AlertDescription>
                </Alert>
              ) : null}

              {errorMessage ? (
                <Alert variant="error">
                  <AlertDescription>{errorMessage}</AlertDescription>
                </Alert>
              ) : loading && !data ? (
                <div className="flex min-h-48 items-center justify-center">
                  <LoadingMark label="正在读取构成记录" />
                </div>
              ) : data && rows.length === 0 ? (
                <EmptyPanel
                  description={
                    debouncedSearch
                      ? "请尝试调整搜索关键字。"
                      : "当前单元格坐标下没有可展示的明细记录。"
                  }
                  icon={<FileSearchIcon />}
                  text="没有匹配的构成记录"
                />
              ) : data ? (
                <div className={loading ? "opacity-60 transition-opacity" : undefined}>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {fields.map((field) => (
                          <SortableHead
                            k={field.member}
                            key={field.member}
                            label={field.title}
                            onToggle={handleToggleSort}
                            sort={sort}
                          />
                        ))}
                        <TableHead className="w-16 text-right">详情</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(() => {
                        const seen = new Map<string, number>();
                        return rows.map((row) => {
                          const sig = canonicalSerialize(row);
                          const seq = (seen.get(sig) ?? 0) + 1;
                          seen.set(sig, seq);
                          return (
                            <TableRow
                              className="cursor-pointer"
                              key={`${offset}:${sig}#${seq}`}
                              onClick={() => setSelectedRow(row)}
                            >
                              {fields.map((field) => (
                                <TableCell key={field.member}>
                                  {cellText(row[field.member])}
                                </TableCell>
                              ))}
                              <TableCell className="text-right">
                                <Button
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setSelectedRow(row);
                                  }}
                                  size="compact"
                                  variant="subtle"
                                >
                                  查看
                                </Button>
                              </TableCell>
                            </TableRow>
                          );
                        });
                      })()}
                    </TableBody>
                  </Table>
                </div>
              ) : null}
            </div>

            {data && data.total_matched > 0 ? (
              <div className="shrink-0 border-pa-line border-t px-6 pb-3">
                <TablePager
                  offset={offset}
                  onOffset={setOffset}
                  pageSize={PAGE_SIZE}
                  total={data.total_matched}
                />
              </div>
            ) : null}
          </div>
        </SheetPopup>
      </Sheet>

      <RecordDetailSheet
        fields={fields}
        onOpenChange={(open) => !open && setSelectedRow(null)}
        open={selectedRow !== null}
        row={selectedRow}
        title={data?.title ? `${data.title} · 行详情` : "记录详情"}
      />
    </>
  );
}
