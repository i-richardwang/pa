import {
  cellText,
  contextualTitle,
  type CrystalBoxPayload,
  type KernelCell,
  measureTitle,
  type Scalar,
} from "@pa/kernel/protocol";
import { useEffect, useMemo, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { columnOrigin, sameOrigin } from "../view_edit.ts";
import { type TableColumn, tableColumns } from "../compiler/table_columns.ts";

export type Sort = { key: string; direction: "asc" | "desc" };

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

export const cellValue = (cell: KernelCell | undefined): Scalar =>
  cell?.suppressed ? null : (cell?.value ?? null);

/**
 * The order rows are shown in before the reader sorts them, where a column decides it: the view's
 * own sort, or for one dimension at one clock its declared order, else the only measure from high
 * to low. Among several measures none ranks the rows, which keep the order of the result.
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
  const [only, ...others] = payload.columns.filter((c) => c.role === "measure");
  return only?.scalar === "number" && !others.length
    ? { sort: { key: only.key, direction: "desc" }, applied: false }
    : undefined;
}

const NOTICE_MS = 2000;
/** Rows a table draws; its search and sort still cover all of them. */
export const MAX_RENDERED_ROWS = 500;
/** Rows a reader takes in at a glance; a longer table can be searched. */
const SEARCHABLE_ROWS = 15;

const flip = (direction: Sort["direction"]) => (direction === "desc" ? "asc" : "desc");

/** A cell of tab-separated text, where a tab or a line break would start another cell. */
const tsvCell = (text: string) => text.replace(/[\t\r\n]+/g, " ");

export interface TableView {
  columns: TableColumn[];
  rows: { row: CrystalBoxPayload["rows"][number]; position: number }[];
  /** The order on screen, and whether the reader chose it. */
  sort?: Sort;
  chosen: boolean;
  toggle: (key: string) => void;
  /** Present where the table is long enough to be searched. */
  search?: { value: string; onChange: (search: string) => void };
  /** What the last copy came to, for as long as it is worth saying. */
  notice: string;
  copy: (write: NonNullable<CardHost["copyText"]>) => Promise<void>;
}

/** The table of one card as its reader has sorted and searched it, held while it is off screen. */
export function useTableView(payload: CrystalBoxPayload): TableView {
  const [notice, setNotice] = useState("");
  const [reader, setReader] = useState<{
    run: string;
    search: string;
    chosen: (Sort & { origin: ReturnType<typeof columnOrigin> }) | null;
  }>({
    run: payload.run_id,
    search: "",
    chosen: null,
  });
  const picked =
    reader.chosen &&
    payload.columns.some((c) => c.key === reader.chosen?.key) &&
    sameOrigin(reader.chosen.origin, columnOrigin(payload, reader.chosen.key))
      ? reader.chosen
      : null;
  // A search looks for rows of one run; a sort goes on with the columns that carry it.
  if (reader.run !== payload.run_id) setReader({ run: payload.run_id, search: "", chosen: picked });
  const setChosen = (chosen: Sort | null) =>
    setReader((now) => ({
      ...now,
      chosen: chosen && { ...chosen, origin: columnOrigin(payload, chosen.key) },
    }));
  const searchable = payload.rows.length > SEARCHABLE_ROWS;
  const search = searchable ? reader.search : "";
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const columns = useMemo(() => tableColumns(payload), [payload]);
  const preset = useMemo(() => defaultSort(payload), [payload]);
  const sort = picked ?? preset?.sort;
  const tie = payload.columns.find((c) => c.role === "dimension")?.key;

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

  return {
    columns,
    rows,
    sort,
    chosen: picked !== null,
    // Every click changes the order on screen: the column the table opens sorted by goes back and
    // forth between its two directions, any other column goes down, up, then back to the opening order.
    toggle: (key) => {
      const active = sort?.key === key ? sort.direction : undefined;
      if (preset?.sort.key === key) {
        const next = active ? flip(active) : preset.sort.direction;
        setChosen(next === preset.sort.direction ? null : { key, direction: next });
      } else setChosen(active === "asc" ? null : { key, direction: active ? "asc" : "desc" });
    },
    ...(searchable && {
      search: {
        value: search,
        onChange: (value: string) => setReader((now) => ({ ...now, search: value })),
      },
    }),
    notice,
    copy: async (write) => {
      const text = [
        columns.map(({ column }) =>
          measureTitle({
            ...column,
            title: contextualTitle(payload, column, { includeClock: true }),
          }),
        ),
        ...rows.map(({ row }) => columns.map(({ column: c }) => cellText(row[c.key], c))),
      ]
        .map((cells) => cells.map(tsvCell).join("\t"))
        .join("\n");
      let copied = false;
      try {
        copied = await write(text);
      } catch {
        // 拒绝写入与写入失败对读者是同一件事，由下面的提示说明。
      }
      setNotice(copied ? "已复制" : "复制失败，请检查剪贴板权限");
    },
  };
}
