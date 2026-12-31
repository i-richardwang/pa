import {
  canonical,
  comparisonPair,
  compareTableValues,
  formatTableCell,
  projectResultTable,
  type ResultTable,
  contextualTitle,
  type CrystalBoxPayload,
  type KernelCell,
  measureTitle,
  type Scalar,
} from "@pa/kernel/protocol";
import { useEffect, useMemo, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { columnOrigin } from "../view_edit.ts";
import { type TableColumn, tableColumns } from "../compiler/table_columns.ts";

export type Sort = { key: string; direction: "asc" | "desc" };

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
  projection: ResultTable;
  overall?: ResultTable["overall_row"];
  columns: TableColumn[];
  rows: { row: CrystalBoxPayload["rows"][number]; position: number }[];
  /** The order on screen, and whether the reader chose it. */
  sort?: Sort;
  chosen: boolean;
  toggle: (key: string) => void;
  /** Present where the table is long enough to be searched. */
  search?: { value: string; active: boolean; onChange: (search: string) => void };
  /** What the last copy came to, for as long as it is worth saying. */
  notice: string;
  copy: (write: NonNullable<CardHost["copyText"]>) => Promise<void>;
}

/** The table of one card as its reader has sorted and searched it, held while it is off screen. */
export function useTableView(payload: CrystalBoxPayload, analysisTable: boolean): TableView {
  const [notice, setNotice] = useState("");
  const querySort = canonical(payload.view_spec.sort ?? []);
  const [reader, setReader] = useState<{
    run: string;
    querySort: string;
    search: string;
    chosen: (Sort & { origin: string }) | null;
  }>({
    run: payload.run_id,
    querySort,
    search: "",
    chosen: null,
  });
  const table = useMemo(() => projectResultTable(payload), [payload]);
  const columns = useMemo(() => tableColumns(table, payload.columns), [table, payload.columns]);
  const overall =
    payload.meta.clock_points.length <= 1 &&
    table.rows.length >= (payload.view_spec.limit === undefined ? 2 : 1)
      ? table.overall_row
      : undefined;
  const origin = (key: string) => {
    const field = table.fields.get(key);
    const current = columnOrigin(payload, field?.measure.key ?? key);
    const comparison = payload.comparison;
    if (!field || field.value === "current" || !comparison) return canonical(current ?? null);
    return canonical([
      field.value,
      field.measure.key,
      current ?? null,
      comparison.kind,
      comparisonPair(comparison, field.measure.key)?.reference.key ?? null,
      comparison.slice?.metrics ?? null,
    ]);
  };
  const picked =
    reader.querySort === querySort &&
    reader.chosen &&
    columns.some(({ column: c }) => c.key === reader.chosen?.key) &&
    reader.chosen.origin === origin(reader.chosen.key)
      ? reader.chosen
      : null;
  if (reader.run !== payload.run_id || reader.querySort !== querySort)
    setReader({ run: payload.run_id, querySort, search: "", chosen: picked });
  const setChosen = (chosen: Sort | null) =>
    setReader((now) => ({
      ...now,
      chosen: chosen && { ...chosen, origin: origin(chosen.key) },
    }));
  const searchable = analysisTable && table.rows.length > SEARCHABLE_ROWS;
  const search = searchable ? reader.search : "";
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const preset = useMemo(() => {
    const order = payload.view_spec.sort?.[0];
    if (order?.value && order.value !== "current") {
      const key = [...table.fields].find(
        ([, field]) => field.measure.key === order.column && field.value === order.value,
      )?.[0];
      return key ? { sort: { key, direction: order.direction }, applied: true } : undefined;
    }
    return defaultSort(payload);
  }, [payload, table]);
  const sort = picked ?? preset?.sort;
  const tie = payload.columns.find((c) => c.role === "dimension")?.key;

  const needle = search.trim().toLowerCase();
  const rows = useMemo(() => {
    const entries = table.rows
      .map((row, position) => ({ row, position }))
      .filter(
        ({ row }) =>
          !needle ||
          columns.some(({ column: c }) =>
            formatTableCell(row[c.key], c, table.fields.get(c.key))
              .text.toLowerCase()
              .includes(needle),
          ),
      );
    const active = picked ?? (preset?.applied ? undefined : preset?.sort);
    if (!active) return entries;
    const orderedValues = table.columns.find((c) => c.key === active.key)?.ordered_values;
    return entries.toSorted((a, b) => {
      const left = cellValue(a.row[active.key]);
      const right = cellValue(b.row[active.key]);
      const order = compareTableValues(left, right, active.direction, orderedValues);
      return order || (tie ? compareTableValues(cellValue(a.row[tie]), cellValue(b.row[tie])) : 0);
    });
  }, [needle, columns, table, picked, preset, tie]);

  return {
    projection: table,
    overall,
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
        active: !!needle,
        onChange: (value: string) => setReader((now) => ({ ...now, search: value })),
      },
    }),
    notice,
    copy: async (write) => {
      const text = [
        columns.map(({ column }) =>
          table.fields.has(column.key)
            ? measureTitle({
                ...column,
                title: table.columns.find((c) => c.key === column.key)!.title,
              })
            : measureTitle({
                ...column,
                title: contextualTitle(payload, column, { includeClock: true }),
              }),
        ),
        ...[...rows.map((r) => r.row), ...(overall ? [overall] : [])].map((row) =>
          columns.map(({ column: c }) =>
            row === overall &&
            c === columns.find((item) => item.column.role === "dimension")?.column
              ? "整体"
              : formatTableCell(row[c.key], c, table.fields.get(c.key)).text,
          ),
        ),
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
