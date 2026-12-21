import type { CrystalBoxPayload, DrilldownPage, Scalar } from "@pa/kernel/protocol";
import { type CrystalDrillCell, LoadingMark } from "@pa/result-view";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { fetchDrilldownRecords } from "#/queries";
import {
  Alert,
  AlertTitle,
  Button,
  EmptyPanel,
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
  TableRow,
} from "#/ui/index";

const PAGE_SIZE = 50;

export type DrillTarget = { payload: CrystalBoxPayload; cell: CrystalDrillCell };
export type DrilldownFetcher = typeof fetchDrilldownRecords;

function display(value: Scalar | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

export function drillContextLabel({ payload, cell }: DrillTarget): string {
  const parts = Object.entries(cell.coordinates).map(([key, value]) => {
    const title = payload.columns.find((c) => c.key === key)?.title ?? key;
    return `${title} ${value === null ? "未分类" : String(value)}`;
  });
  if (cell.clockLabel) parts.unshift(cell.clockLabel);
  return [payload.title, ...parts].join(" · ");
}

/**
 * Real-name records behind one aggregate cell. They travel only over the console's own RPC and
 * live strictly in component-local state — never cached in TanStack Query or forwarded to agents.
 */
export function RecordsSheet({
  target,
  onClose,
  fetchRecords = fetchDrilldownRecords,
}: {
  target: DrillTarget | null;
  onClose: () => void;
  fetchRecords?: DrilldownFetcher;
}): ReactElement {
  const identity = target
    ? JSON.stringify([target.payload.run_id, target.cell.coordinates, target.cell.clockLabel])
    : "";
  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open={target != null}>
      <SheetPopup className="sm:max-w-3xl" side="right">
        <SheetHeader>
          <SheetTitle>构成记录</SheetTitle>
          <SheetDescription>{target ? drillContextLabel(target) : null}</SheetDescription>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-3">
          {target ? (
            <RecordsBody fetchRecords={fetchRecords} key={identity} target={target} />
          ) : null}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}

function RecordsBody({
  target,
  fetchRecords,
}: {
  target: DrillTarget;
  fetchRecords: DrilldownFetcher;
}): ReactElement {
  const [page, setPage] = useState<DrilldownPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<unknown>(null);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState<{ sort_by: string; sort_dir: "asc" | "desc" }>();
  useEffect(() => {
    if (search.trim() === term) return;
    const timer = setTimeout(() => {
      setOffset(0);
      setTerm(search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [search, term]);
  const seqRef = useRef(0);

  const runId = target.payload.run_id;
  const clockLabel = target.cell.clockLabel;
  const coordinatesKey = JSON.stringify(target.cell.coordinates);

  useEffect(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setLoading(true);
    setFetchError(null);
    void fetchRecords(
      {
        run_id: runId,
        cell_coordinates: JSON.parse(coordinatesKey) as Record<string, Scalar>,
        ...(clockLabel && { clock_label: clockLabel }),
        offset,
        ...sort,
        ...(term && { search: term }),
        limit: PAGE_SIZE,
      },
      controller.signal,
    ).then(
      (nextPage) => {
        if (seqRef.current !== seq || controller.signal.aborted) return;
        setPage(nextPage);
        setLoading(false);
      },
      (reason: unknown) => {
        if (seqRef.current !== seq || controller.signal.aborted) return;
        setFetchError(reason);
        setLoading(false);
      },
    );
    return () => {
      seqRef.current += 1;
      controller.abort();
    };
  }, [runId, coordinatesKey, clockLabel, offset, fetchRecords, sort, term]);

  // Clear local PII state immediately when the inspected cell changes or the sheet unmounts.
  useEffect(() => {
    if (runId || coordinatesKey || clockLabel) {
      setPage(null);
    }
    return () => setPage(null);
  }, [runId, coordinatesKey, clockLabel]);

  const error = errorText(fetchError);
  const from = page?.rows.length ? page.offset + 1 : 0;
  const to = page ? page.offset + page.rows.length : 0;

  const controls = (
    <>
      <div
        className="rounded-lg bg-surface-secondary p-2 text-2xs text-secondary"
        title={page?.publication_version}
      >
        受控实名明细 · 本次查阅已记入合规审计日志
      </div>
      <input
        className="rounded-lg border border-trans-10 px-3 py-2 text-xs"
        type="search"
        aria-label="搜索明细"
        placeholder="搜索明细…"
        maxLength={100}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
    </>
  );
  if (error) {
    return (
      <>
        {controls}
        <Alert variant="error">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      </>
    );
  }
  if (!page) return <LoadingMark className="py-16" />;
  if (page.rows.length === 0)
    return (
      <>
        {controls}
        <EmptyPanel text="该单元格没有可查看的记录" />
      </>
    );
  const entries = page.rows.map((row, index) => ({ row, position: page.offset + index }));

  return (
    <>
      {controls}
      <div className="flex items-center justify-between text-secondary text-2xs tabular-nums">
        <span>
          共 {page.total_matched} 条 · 第 {from}–{to} 条
        </span>
      </div>
      <div className={loading ? "opacity-60" : undefined}>
        <Table>
          <TableHeader>
            <TableRow>
              {page.columns.map((c) => (
                <TableHead
                  className="first:sticky first:left-0 first:z-10 first:bg-surface-primary"
                  aria-sort={
                    sort?.sort_by === c.key
                      ? sort.sort_dir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                  key={c.key}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOffset(0);
                      setSort({
                        sort_by: c.key,
                        sort_dir:
                          sort?.sort_by === c.key && sort.sort_dir === "asc" ? "desc" : "asc",
                      });
                    }}
                  >
                    {c.title}{" "}
                    {sort?.sort_by === c.key ? (sort.sort_dir === "asc" ? "↑" : "↓") : "↕"}
                  </button>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map(({ row, position }) => (
              <TableRow key={position}>
                {page.columns.map((c) => (
                  <TableCell
                    className={
                      "first:sticky first:left-0 first:bg-surface-primary " +
                      (c.scalar === "number" ? "text-right tabular-nums" : "")
                    }
                    key={c.key}
                  >
                    {display(row[c.key])}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {page.offset > 0 || page.has_more ? (
        <div className="flex items-center justify-end gap-2 text-xs">
          <form
            className="inline-flex items-center gap-1.5 text-secondary tabular-nums"
            key={page.offset}
            onSubmit={(e) => {
              e.preventDefault();
              setOffset((Number(new FormData(e.currentTarget).get("page")) - 1) * page.limit);
            }}
          >
            <input
              className="h-7 w-14 rounded-md border border-trans-10 bg-surface-primary px-2 text-primary text-xs tabular-nums pa-focus"
              type="number"
              aria-label="跳至页码"
              name="page"
              required
              min={1}
              max={Math.ceil(page.total_matched / page.limit)}
              defaultValue={1 + page.offset / page.limit}
            />
            <span>/ {Math.ceil(page.total_matched / page.limit)} 页</span>
            <Button disabled={loading} size="xs" type="submit" variant="secondary">
              跳转
            </Button>
          </form>
          <Button
            disabled={loading || page.offset === 0}
            onClick={() => setOffset(Math.max(0, page.offset - page.limit))}
            size="xs"
            variant="tertiary"
          >
            <ChevronLeftIcon aria-hidden="true" />
            上一页
          </Button>
          <Button
            disabled={loading || !page.has_more}
            onClick={() => setOffset(page.offset + page.limit)}
            size="xs"
            variant="tertiary"
          >
            下一页
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </>
  );
}
