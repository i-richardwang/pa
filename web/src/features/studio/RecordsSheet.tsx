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
  }, [runId, coordinatesKey, clockLabel, offset, fetchRecords]);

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

  if (error) {
    return (
      <Alert variant="error">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  }
  if (!page) return <LoadingMark className="py-16" />;
  if (page.rows.length === 0) return <EmptyPanel text="该单元格没有可查看的记录" />;
  const entries = page.rows.map((row, index) => ({ row, position: page.offset + index }));

  return (
    <>
      <div className="flex items-center justify-between text-secondary text-2xs tabular-nums">
        <span>
          共 {page.total_matched} 条 · 第 {from}–{to} 条
        </span>
        <span className="font-mono">{page.publication_version}</span>
      </div>
      <div className={loading ? "opacity-60" : undefined}>
        <Table>
          <TableHeader>
            <TableRow>
              {page.columns.map((c) => (
                <TableHead className={c.scalar === "number" ? "text-right" : undefined} key={c.key}>
                  {c.title}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map(({ row, position }) => (
              <TableRow key={position}>
                {page.columns.map((c) => (
                  <TableCell
                    className={c.scalar === "number" ? "text-right tabular-nums" : undefined}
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
        <div className="flex justify-end gap-2">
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
