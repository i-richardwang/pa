import type { CrystalBoxPayload, KernelCell, OutputColumn, Scalar } from "@pa/kernel/protocol";
import { ArrowDown, ArrowUp, ChevronRight, Copy } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMeasureValue } from "../compiler/format.ts";
import { drillCell, ValueCell } from "./ValueCell.tsx";
import type { CrystalDrillCell } from "./CrystalBoxCard.tsx";

function cellText(cell: KernelCell | undefined, c: OutputColumn) {
  return cell?.suppressed ? "已隐藏" : formatMeasureValue(cell?.value, c);
}
type Sort = { key: string; direction: "asc" | "desc" } | null;

function compareCells(a: Scalar, b: Scalar, orderedValues?: readonly string[]): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (orderedValues?.length && typeof a === "string" && typeof b === "string") {
    const ia = orderedValues.indexOf(a);
    const ib = orderedValues.indexOf(b);
    if (ia >= 0 || ib >= 0) {
      const ra = ia >= 0 ? ia : orderedValues.length;
      const rb = ib >= 0 ? ib : orderedValues.length;
      if (ra !== rb) return ra - rb;
    }
  }
  return String(a).localeCompare(String(b), "zh-CN");
}

export function TableStage({
  payload,
  onDrill,
  drillableDimension,
  onDrillGroup,
}: {
  payload: CrystalBoxPayload;
  onDrill?: (cell: CrystalDrillCell) => void;
  drillableDimension?: { columnKey: string; nextTitle: string };
  onDrillGroup?: (columnKey: string, value: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [sort, setSort] = useState<Sort>(null);
  const singleClock =
    payload.columns.every((c) => c.role !== "clock") || payload.meta.clock_points.length <= 1;
  const dims = useMemo(
    () => payload.columns.filter((c) => c.role === "dimension"),
    [payload.columns],
  );
  const primaryMeasure = useMemo(() => {
    const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
    return measures.find((m) => m.key === payload.primary_measure) ?? measures[0];
  }, [payload.columns, payload.primary_measure]);

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const entries = payload.rows
      .map((row, position) => ({ row, position }))
      .filter(
        ({ row }) =>
          !needle ||
          payload.columns.some((c) => cellText(row[c.key], c).toLowerCase().includes(needle)),
      );
    if (sort) {
      const orderedValues = payload.columns.find((c) => c.key === sort.key)?.ordered_values;
      const factor = sort.direction === "asc" ? 1 : -1;
      return entries.toSorted((a, b) => {
        const av = a.row[sort.key],
          bv = b.row[sort.key];
        const left = av?.suppressed ? null : (av?.value ?? null),
          right = bv?.suppressed ? null : (bv?.value ?? null);
        return left === null || right === null
          ? Number(left === null) - Number(right === null)
          : factor * compareCells(left, right, orderedValues);
      });
    }
    if (payload.view_spec?.sort?.length) return entries;
    if (singleClock && dims.length === 1) {
      const dim = dims[0]!;
      if (dim.ordered_values?.length) {
        return entries.toSorted((a, b) =>
          compareCells(
            a.row[dim.key]?.value ?? null,
            b.row[dim.key]?.value ?? null,
            dim.ordered_values,
          ),
        );
      }
      if (primaryMeasure) {
        return entries.toSorted((a, b) => {
          const va = a.row[primaryMeasure.key]?.suppressed
            ? null
            : (a.row[primaryMeasure.key]?.value ?? null);
          const vb = b.row[primaryMeasure.key]?.suppressed
            ? null
            : (b.row[primaryMeasure.key]?.value ?? null);
          if (va === null && vb === null)
            return compareCells(a.row[dim.key]?.value ?? null, b.row[dim.key]?.value ?? null);
          if (va === null) return 1;
          if (vb === null) return -1;
          const cmp = compareCells(vb, va);
          return cmp !== 0
            ? cmp
            : compareCells(a.row[dim.key]?.value ?? null, b.row[dim.key]?.value ?? null);
        });
      }
    }
    return entries;
  }, [
    search,
    payload.columns,
    payload.rows,
    payload.view_spec?.sort?.length,
    sort,
    singleClock,
    dims,
    primaryMeasure,
  ]);

  const overallRow =
    singleClock &&
    dims.length >= 1 &&
    payload.rows.length >= (payload.view_spec?.limit !== undefined ? 1 : 2)
      ? payload.overall_row
      : undefined;
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("已复制");
    } catch {
      setNotice("复制失败，请检查剪贴板权限");
    }
  }
  const toggle = (key: string) =>
    setSort((s) =>
      s?.key !== key
        ? { key, direction: "desc" }
        : s.direction === "desc"
          ? { key, direction: "asc" }
          : null,
    );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-secondary text-xs">
        {payload.rows.length > 15 && (
          <input
            type="search"
            className="rounded-md border border-trans-10 px-2 py-1 pa-focus"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选表内数据"
            aria-label="筛选表内数据"
          />
        )}
        <span className="ml-auto" role="status">
          {notice}
        </span>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1 rounded-md p-1 hover:bg-trans-5 pa-focus"
          onClick={() =>
            copy(
              [
                payload.columns.map((c) => c.title),
                ...rows.map(({ row }) => payload.columns.map((c) => cellText(row[c.key], c))),
              ]
                .map((row) => row.join("\t"))
                .join("\n"),
            )
          }
        >
          <Copy className="size-3" />
          复制表格
        </button>
      </div>
      <div className="max-h-[28rem] overflow-auto rounded-lg border border-trans-10">
        <table className="w-full border-collapse text-xs tabular-nums">
          <thead className="sticky top-0 z-20 bg-surface-secondary">
            <tr>
              {payload.columns.map((c) => {
                const numeric = c.role === "measure";
                const active = sort?.key === c.key ? sort.direction : undefined;
                return (
                  <th
                    key={c.key}
                    aria-sort={
                      active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined
                    }
                    className={`first:sticky first:left-0 first:bg-surface-secondary px-3 py-2 font-book text-secondary ${numeric ? "text-right" : "text-left"}`}
                  >
                    <button
                      type="button"
                      onClick={() => toggle(c.key)}
                      className="inline-flex cursor-pointer items-center gap-1 pa-focus"
                    >
                      {c.title}
                      {active === "asc" && <ArrowUp className="size-3" />}
                      {active === "desc" && <ArrowDown className="size-3" />}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row, position }) => (
              <tr key={position} className="group/row border-trans-10 border-t hover:bg-trans-2">
                {payload.columns.map((c) => {
                  const rawVal = row[c.key]?.suppressed ? null : row[c.key]?.value;
                  const canDrillOrg =
                    onDrillGroup &&
                    drillableDimension?.columnKey === c.key &&
                    typeof rawVal === "string" &&
                    rawVal.length > 0;
                  return (
                    <td
                      key={c.key}
                      className={`first:sticky first:left-0 first:bg-surface-primary group-hover/row:first:bg-surface-secondary px-3 py-1.5 text-primary ${c.role === "measure" ? "text-right" : "text-left"}`}
                    >
                      <div className="group/cell inline-flex items-center gap-1">
                        {canDrillOrg ? (
                          <button
                            type="button"
                            title={`下钻查看「${rawVal}」下级${drillableDimension.nextTitle}`}
                            onClick={() => onDrillGroup(c.key, rawVal)}
                            className="group inline-flex cursor-pointer items-center gap-0.5 rounded-xs text-primary hover:text-interactive-base pa-focus"
                          >
                            <span>{rawVal}</span>
                            <ChevronRight
                              aria-hidden="true"
                              className="size-3 text-tertiary opacity-0 transition-opacity group-hover:opacity-100"
                            />
                          </button>
                        ) : (
                          <ValueCell
                            cell={row[c.key]}
                            column={c}
                            onDrill={
                              onDrill && c.role === "measure"
                                ? () => onDrill(drillCell(row, payload))
                                : undefined
                            }
                          />
                        )}
                        <button
                          type="button"
                          aria-label={`复制${c.title}`}
                          className="cursor-pointer rounded-sm text-secondary opacity-0 group-hover/cell:opacity-100 hover:text-primary focus:opacity-100 pointer-coarse:opacity-100 pa-focus"
                          onClick={() => copy(cellText(row[c.key], c))}
                        >
                          <Copy className="size-3" />
                        </button>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {overallRow && (
            <tfoot className="sticky bottom-0 z-10 bg-surface-secondary font-book">
              <tr className="border-trans-15 border-t">
                {payload.columns.map((c) => (
                  <td
                    key={c.key}
                    className={`first:sticky first:left-0 first:bg-surface-secondary px-3 py-1.5 text-primary ${c.role === "measure" ? "text-right" : "text-left"}`}
                  >
                    {c === dims[0] ? (
                      "整体"
                    ) : c.role === "measure" ? (
                      <ValueCell cell={overallRow[c.key]} column={c} />
                    ) : (
                      <span className="text-tertiary">—</span>
                    )}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}
