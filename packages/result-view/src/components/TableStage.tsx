import type { CrystalBoxPayload, KernelCell, OutputColumn, Scalar } from "@pa/kernel/protocol";
import { ArrowDown, ArrowUp, ChevronRight, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { CardHost, CrystalDrillCell } from "../card_host.ts";
import { formatMeasureValue } from "../compiler/format.ts";
import { HIDDEN_VALUE } from "../compiler/readout.ts";
import { scrollPane } from "../scene.ts";
import type { OrgDrill } from "../view_edit.ts";
import { SearchField } from "./control_kit.tsx";
import { drillCell, ValueCell } from "./ValueCell.tsx";

function cellText(cell: KernelCell | undefined, c: OutputColumn) {
  return cell?.suppressed ? HIDDEN_VALUE : formatMeasureValue(cell?.value, c);
}
type Sort = { key: string; direction: "asc" | "desc" };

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

const cellValue = (cell: KernelCell | undefined): Scalar =>
  cell?.suppressed ? null : (cell?.value ?? null);

/**
 * The order rows arrive in when the reader has not sorted them: the view's own sort, or for one
 * dimension at one clock its declared order, else the primary measure from high to low.
 */
function defaultSort(payload: CrystalBoxPayload): { sort: Sort; applied: boolean } | undefined {
  const own = payload.view_spec.sort?.[0];
  if (own) return { sort: { key: own.column, direction: own.direction }, applied: true };
  const dims = payload.columns.filter((c) => c.role === "dimension");
  const singleClock =
    payload.columns.every((c) => c.role !== "clock") || payload.meta.clock_points.length <= 1;
  if (!singleClock || dims.length !== 1) return undefined;
  const dim = dims[0]!;
  if (dim.ordered_values?.length)
    return { sort: { key: dim.key, direction: "asc" }, applied: false };
  const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  const primary = measures.find((m) => m.key === payload.primary_measure) ?? measures[0];
  return primary && { sort: { key: primary.key, direction: "desc" }, applied: false };
}

const COPIED_MS = 2000;

export function TableStage({
  payload,
  fill,
  onDrill,
  orgDrill,
  onDrillGroup,
  copyText,
}: {
  payload: CrystalBoxPayload;
  fill: boolean;
  onDrill?: (cell: CrystalDrillCell) => void;
  orgDrill?: OrgDrill;
  onDrillGroup?: (value: string) => void;
  copyText?: CardHost["copyText"];
}) {
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [chosen, setChosen] = useState<Sort | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), COPIED_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const preset = useMemo(() => defaultSort(payload), [payload]);
  const picked = chosen && payload.columns.some((c) => c.key === chosen.key) ? chosen : null;
  const sort = picked ?? preset?.sort;
  const dims = payload.columns.filter((c) => c.role === "dimension");
  const tie = dims[0]?.key;

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const entries = payload.rows
      .map((row, position) => ({ row, position }))
      .filter(
        ({ row }) =>
          !needle ||
          payload.columns.some((c) => cellText(row[c.key], c).toLowerCase().includes(needle)),
      );
    const active = picked ?? (preset?.applied ? undefined : preset?.sort);
    if (!active) return entries;
    const orderedValues = payload.columns.find((c) => c.key === active.key)?.ordered_values;
    const factor = active.direction === "asc" ? 1 : -1;
    return entries.toSorted((a, b) => {
      const left = cellValue(a.row[active.key]);
      const right = cellValue(b.row[active.key]);
      if (left === null || right === null) {
        if (left !== right) return Number(left === null) - Number(right === null);
      } else {
        const order = factor * compareCells(left, right, orderedValues);
        if (order !== 0) return order;
      }
      return tie ? compareCells(cellValue(a.row[tie]), cellValue(b.row[tie])) : 0;
    });
  }, [search, payload.columns, payload.rows, picked, preset, tie]);

  const singleClock =
    payload.columns.every((c) => c.role !== "clock") || payload.meta.clock_points.length <= 1;
  const overallRow =
    singleClock &&
    dims.length >= 1 &&
    payload.rows.length >= (payload.view_spec.limit !== undefined ? 1 : 2)
      ? payload.overall_row
      : undefined;
  async function copy(write: NonNullable<CardHost["copyText"]>) {
    const text = [
      payload.columns.map((c) => c.title),
      ...rows.map(({ row }) => payload.columns.map((c) => cellText(row[c.key], c))),
    ]
      .map((row) => row.join("\t"))
      .join("\n");
    setNotice((await write(text)) ? "已复制" : "复制失败，请检查剪贴板权限");
  }
  const toggle = (key: string) =>
    setChosen((s) =>
      s?.key !== key
        ? { key, direction: "desc" }
        : s.direction === "desc"
          ? { key, direction: "asc" }
          : null,
    );
  return (
    <div data-stage="table" className={fill ? "flex min-h-0 flex-1 flex-col gap-2" : "space-y-2"}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 text-secondary text-xs">
        {payload.rows.length > 15 && (
          <SearchField
            label="筛选表内数据"
            placeholder="筛选表内数据"
            value={search}
            onChange={setSearch}
            className="rounded-md border border-trans-10 px-2 py-1 pa-focus"
          />
        )}
        <span className="ml-auto" role="status">
          {notice}
        </span>
        {copyText && (
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md p-1 hover:bg-trans-5 pa-focus"
            onClick={() => void copy(copyText)}
          >
            <Copy className="size-3" />
            复制表格
          </button>
        )}
      </div>
      <div className={`rounded-lg border border-trans-10 ${scrollPane(fill)}`}>
        <table className="w-full border-collapse text-xs tabular-nums">
          <thead className="sticky top-0 z-20 bg-surface-secondary">
            <tr>
              {payload.columns.map((c) => {
                const numeric = c.role === "measure";
                const direction = sort?.key === c.key ? sort.direction : undefined;
                const Arrow = direction === "asc" ? ArrowUp : ArrowDown;
                return (
                  <th
                    key={c.key}
                    aria-sort={
                      direction === "asc"
                        ? "ascending"
                        : direction === "desc"
                          ? "descending"
                          : undefined
                    }
                    className={`px-3 py-2 font-book text-secondary first:sticky first:left-0 first:bg-surface-secondary ${numeric ? "text-right" : "text-left"}`}
                  >
                    <button
                      type="button"
                      onClick={() => toggle(c.key)}
                      className="inline-flex cursor-pointer items-center gap-1 pa-focus"
                    >
                      {c.title}
                      {direction && (
                        <Arrow
                          data-sort={picked ? "chosen" : "default"}
                          className={`size-3 ${picked ? "text-primary" : "text-tertiary"}`}
                        />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row, position }) => (
              <tr
                key={position}
                className="group/row border-trans-10 border-t hover:bg-surface-secondary"
              >
                {payload.columns.map((c) => {
                  const raw = cellValue(row[c.key]);
                  const drillable =
                    onDrillGroup && orgDrill?.column === c.key && typeof raw === "string" && raw;
                  return (
                    <td
                      key={c.key}
                      className={`px-3 py-1.5 text-primary first:sticky first:left-0 first:bg-surface-primary group-hover/row:first:bg-surface-secondary ${c.role === "measure" ? "text-right" : "text-left"}`}
                    >
                      {drillable ? (
                        <button
                          type="button"
                          title={`下钻查看「${raw}」下级${orgDrill.next.title}`}
                          onClick={() => onDrillGroup(raw)}
                          className="group inline-flex cursor-pointer items-center gap-0.5 rounded-xs text-primary hover:text-interactive-base pa-focus"
                        >
                          <span>{raw}</span>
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
                    className={`px-3 py-1.5 text-primary first:sticky first:left-0 first:bg-surface-secondary ${c.role === "measure" ? "text-right" : "text-left"}`}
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
    </div>
  );
}
