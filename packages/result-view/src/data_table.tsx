import { Fragment } from "react";
import type { ColumnMetadata, ResultRow } from "@pa/semantic";
import {
  bucketLabel,
  drillCell,
  formatValue,
  type ViewModel,
  type DrillAction,
} from "./compiler.ts";
import { TABLE_SHADING_TOKENS } from "./design_tokens.ts";
export function DataTable({
  model,
  onDrilldown,
}: {
  model: Extract<ViewModel, { type: "table" }>;
  onDrilldown?: DrillAction;
}) {
  const { result, prefs } = model;
  const palette = prefs.table_shading && TABLE_SHADING_TOKENS.palettes[prefs.table_shading];
  const hidden = new Set(
    result.metadata.suppressed_cells?.map((v) => JSON.stringify([v.summary, v.row, v.column])),
  );
  const ranges = new Map(
    result.columns
      .filter((c) => c.role === "measure")
      .map((c) => {
        const values = result.rows
          .map((r) => r[c.key])
          .filter((n): n is number => typeof n === "number");
        return [c.key, [Math.min(...values), Math.max(...values)]];
      }),
  );
  const cell = (row: ResultRow, c: ColumnMetadata, index: number, summary: boolean) => {
    const pinned = summary && prefs.column_axis === "rows";
    const value = row[c.key],
      range = ranges.get(c.key);
    const shade =
      palette && !summary && range && typeof value === "number"
        ? palette.stops[
            range[1] === range[0] ? 1 : Math.round(((value - range[0]) / (range[1] - range[0])) * 2)
          ]
        : undefined;
    const protectedCell = hidden.has(JSON.stringify([summary, index, c.key]));
    const display =
      c.role === "time"
        ? (summary ? "总计 · " : "") + bucketLabel(result.metadata.buckets[Number(value)])
        : protectedCell
          ? "已保护"
          : formatValue(value, c);
    const drill = drillCell(result, row, c, summary);
    return (
      <td
        key={c.key}
        className={[c.role === "measure" && "rv-num", pinned && "rv-total-col"]
          .filter(Boolean)
          .join(" ")}
        style={
          pinned
            ? { insetInlineEnd: (result.summary_rows.length - index - 1) * 128 }
            : shade
              ? {
                  backgroundColor: `color-mix(in srgb, light-dark(${shade.light}, ${shade.dark}) 24%, var(--pa-bg))`,
                }
              : undefined
        }
      >
        {onDrilldown && drill && !protectedCell ? (
          <button type="button" title="查看构成记录" onClick={() => onDrilldown(drill)}>
            {display}
          </button>
        ) : (
          display
        )}
      </td>
    );
  };
  const header = (c: ColumnMetadata) => (
    <th key={c.key} title={c.user_note ? String(c.user_note) : undefined}>
      {c.title}
      {c.user_note ? " ⓘ" : ""}
    </th>
  );
  const renderRows = (rows: ResultRow[], summary: boolean) =>
    rows.map((r, i) => (
      <tr key={JSON.stringify(r)}>{result.columns.map((c) => cell(r, c, i, summary))}</tr>
    ));
  return (
    <div className="rv-scroll">
      <table>
        {prefs.column_axis === "rows" ? (
          <tbody>
            {result.columns.map((c) => (
              <tr key={c.key}>
                {header(c)}
                {result.rows.map((r, i) => (
                  <Fragment key={JSON.stringify(r)}>{cell(r, c, i, false)}</Fragment>
                ))}
                {result.summary_rows.map((r, i) => (
                  <Fragment key={`total${r.bucket_idx}`}>{cell(r, c, i, true)}</Fragment>
                ))}
              </tr>
            ))}
          </tbody>
        ) : (
          <>
            <thead>
              <tr>{result.columns.map(header)}</tr>
            </thead>
            <tbody>{renderRows(result.rows, false)}</tbody>
            <tfoot>{renderRows(result.summary_rows, true)}</tfoot>
          </>
        )}
      </table>
      {!result.rows.length && <p>当前条件下没有数据</p>}
    </div>
  );
}
