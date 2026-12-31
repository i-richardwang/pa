import {
  cellText,
  type CrystalBoxPayload,
  drillableCell,
  dotted,
  formatMeasureDelta,
  formatMeasureValue,
  HIDDEN_LABEL,
  isPercent,
  periodText,
  PRODUCT_NAME,
  signOf,
  unitLabel,
} from "@pa/kernel/protocol";
import { ArrowUpRight, LockKeyhole } from "lucide-react";
import type { CSSProperties } from "react";
import { comparisonLookup, comparisonNames } from "../compiler/comparison.ts";
import { type CrystalDrillCell, recordLabel } from "../card_host.ts";
import { type StageHeight, listPane } from "../scene.ts";
import { type MeasureEntry, MeasureName } from "./MeasureDefinition.tsx";
import { ValueCell, SUPPRESSED_TITLE } from "./ValueCell.tsx";
import { SIGN_TONE } from "./sign_tone.ts";

/** A figure held back says so in words: at the size of a figure a dash would read as one. */
function HiddenFigure() {
  return (
    <span
      data-suppressed="true"
      title={SUPPRESSED_TITLE}
      className="inline-flex items-center gap-1.5 font-normal text-lg text-secondary tracking-normal"
    >
      <LockKeyhole className="size-4" />
      {HIDDEN_LABEL}
    </span>
  );
}

/** Upper bound of a figure's width in em, for the medium weight with tabular digits. */
const figureWidth = (text: string) =>
  [...text].reduce(
    (sum, char) => sum + (/[.,\s]/.test(char) ? 0.32 : char === "%" || char > "\u2e80" ? 1 : 0.66),
    0,
  );

export function KpiStage({
  payload,
  compact,
  summary = false,
  height,
  fullscreen,
  onDrill,
  external = false,
  hasRecords,
}: Omit<MeasureEntry, "column"> & {
  compact: boolean;
  summary?: boolean;
  height: StageHeight;
  fullscreen: boolean;
  onDrill?: (cell: CrystalDrillCell) => void;
  external?: boolean;
  hasRecords?: boolean;
}) {
  // A shifted clock names its own reference point; any other reference is named by its label.
  const shifted = payload.comparison?.kind === "yoy" || payload.comparison?.kind === "mom";
  const lookup = comparisonLookup(payload);
  const measures = payload.columns
    .filter((c) => c.role === "measure")
    .toSorted(
      (a, b) =>
        Number(b.key === payload.primary_measure) - Number(a.key === payload.primary_measure),
    );
  const group = payload.columns.filter(
    (c) => c.role === "dimension" || (payload.rows.length > 1 && c.role === "clock"),
  );
  const count = payload.rows.length * measures.length;
  const sole = count === 1;
  const size = summary
    ? "text-[length:min(32px,var(--pa-figure-fit))] tracking-tight"
    : sole
      ? "text-[length:min(26px,var(--pa-figure-fit))]"
      : count <= 4 && !compact
        ? "text-[length:min(23.5px,var(--pa-figure-fit))]"
        : "text-[length:min(17px,var(--pa-figure-fit))]";
  // A figure cut short reads as another figure, so all of them shrink together until the widest
  // fits its column. Text wraps instead.
  const widest = Math.max(
    1,
    ...payload.rows.flatMap((row) =>
      measures.map((c) =>
        typeof row[c.key]?.value === "number" ? figureWidth(cellText(row[c.key], c)) : 0,
      ),
    ),
  );
  const fit = { "--pa-figure-fit": `${(100 / widest).toFixed(2)}cqi` } as CSSProperties;
  // Several measures of a group stand under its name, so no label is cut short at the measure.
  const headed = group.length > 0 && measures.length > 1;
  // Figures start under the title and leave the rest of a tall frame below them, as a list does;
  // full screen has nothing beside them, so a lone one takes the middle.
  const grid = `grid ${
    sole
      ? fullscreen
        ? "content-center text-center"
        : "content-start"
      : compact
        ? "content-start grid-cols-[repeat(auto-fit,minmax(min(100%,9.5rem),1fr))] gap-x-6 gap-y-3"
        : "content-start grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-x-6 gap-y-4"
  }`;
  const groupOf = (row: CrystalBoxPayload["rows"][number]) =>
    group.map((c) => cellText(row[c.key], c)).join(" · ");
  // Several figures in a tile keep the change beside the figure, which leaves room for more rows.
  const beside = compact && (!sole || summary);
  const figures = (row: CrystalBoxPayload["rows"][number], rowIndex: number) =>
    measures.map((column) => {
      const cell = row[column.key];
      const open =
        onDrill && drillableCell(payload, column.key, rowIndex)
          ? () => onDrill({ measure: column.key, row: rowIndex })
          : undefined;
      const records = recordLabel(column.drilldown?.kind);
      const entry = lookup(row, column.key);
      const reference =
        payload.comparison && comparisonNames(payload.comparison, column.key).reference;
      const base = payload.comparison?.reference_rows?.[rowIndex]?.[column.key];
      const delta = entry && formatMeasureDelta(entry);
      // The relative change stands in only where it reads in the difference's direction.
      const relative = delta?.change && signOf(delta.change) === delta.sign;
      const change = entry && delta && (
        <span title={delta.diff} className={`mr-1 font-book ${SIGN_TONE[delta.sign]}`}>
          {relative ? delta.change : delta.diff}
        </span>
      );
      const name = dotted([groupOf(row), column.title].filter(Boolean));
      const unit =
        !cell?.suppressed && typeof cell?.value === "number" && !isPercent(column)
          ? unitLabel(column)
          : "";
      return (
        <div
          key={JSON.stringify([rowIndex, column.key])}
          className={`@container relative min-w-0 ${sole ? "" : "before:absolute before:inset-y-0 before:-left-3 before:border-l before:border-trans-10"}`}
        >
          {/* A lone figure under a title of the same name goes without a second one. */}
          <p
            className={
              sole && payload.title.includes(name)
                ? "sr-only"
                : "-mb-1 truncate pb-1 text-gray-stronger text-xs leading-5"
            }
            title={name}
          >
            {!headed && group.length > 0 && `${groupOf(row)} · `}
            <MeasureName payload={payload} column={column}>
              {column.title}
            </MeasureName>
          </p>
          <div
            className={`${beside ? "mt-0.5" : "mt-1"} font-book leading-tight tabular-nums ${size} ${beside ? "flex flex-wrap items-baseline gap-x-2" : ""}`}
            style={fit}
          >
            {cell?.suppressed ? (
              <HiddenFigure />
            ) : (
              <ValueCell column={column} cell={cell} onDrill={open} />
            )}
            {unit && (
              <span
                className={`inline-block text-secondary text-xs font-normal tracking-normal ${beside ? "" : "ml-1.5"}`}
              >
                {unit}
              </span>
            )}
            {beside && change && <span className="text-xs tracking-normal">{change}</span>}
          </div>
          {!entry && base && (
            <p className="text-secondary text-xs tabular-nums">
              {periodText(reference ?? "对照")} · {cellText(base, column)}
            </p>
          )}
          {change && (
            <p
              className={`text-secondary text-xs tabular-nums ${summary ? "mt-2 border-t border-dashed border-trans-15 pt-2" : beside ? "" : "mt-1"}`}
            >
              {!beside && change}
              {/* A narrow column breaks before what the figure is held against, not inside it. */}
              <span className="inline-block">
                较 {periodText((shifted && entry.reference_clock_label) || reference || "对照")} 的{" "}
                {formatMeasureValue(entry.reference_value, column)}
              </span>
            </p>
          )}
          {sole && open && !hasRecords && (
            <button
              type="button"
              className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-xs text-xs text-interactive-strong hover:underline pa-focus"
              onClick={open}
            >
              {external ? (
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              ) : (
                <LockKeyhole aria-hidden="true" className="size-3" />
              )}
              {external ? `在 ${PRODUCT_NAME} 中查看` : "查看"}
              {records}
            </button>
          )}
        </div>
      );
    });
  if (headed)
    return (
      <div data-stage="kpi" className={`pa-fade-both space-y-5 py-1 ${listPane(height)}`}>
        {payload.rows.map((row, rowIndex) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 行的次序就是它在这次结果里的身份，分组名可能重复
          <section key={rowIndex} data-group={groupOf(row)}>
            <h3 className="mb-2 truncate font-book text-primary text-xs">{groupOf(row)}</h3>
            <div className={`${grid} overflow-x-clip`}>{figures(row, rowIndex)}</div>
          </section>
        ))}
      </div>
    );
  return (
    <div data-stage="kpi" className={`pa-fade-both ${grid} py-1 ${listPane(height)}`}>
      {payload.rows.flatMap(figures)}
    </div>
  );
}
