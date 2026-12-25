import {
  type AttributionColumnRole,
  type AttributionConservation,
  type AttributionDimension,
  attributionHeadline,
  type AttributionMode,
  type AttributionPayload,
  attributionTable,
  type AttributionTable,
  DEFAULT_ATTRIBUTION_SLICES,
  dimensionSignal,
  dotted,
  type ExplainedDimension,
  isPercent,
  measureTitle,
  periodText,
  SLICE_LABEL,
} from "@pa/kernel/protocol";
import { LockKeyhole } from "lucide-react";
import { useId, useState } from "react";
import { Segmented, tag } from "./control_kit.tsx";
import { DisclosureButton } from "./Disclosure.tsx";
import { DivergingBar } from "./DivergingBar.tsx";
import { MeasurePicker } from "./MeasurePicker.tsx";
import { PanelError } from "./PanelError.tsx";
import { SIGN_TONE } from "./sign_tone.ts";

const { contribution, rate_effect, mix_effect, deviation, weight } = SLICE_LABEL;

/** How the figures of a dimension are to be read, and for a rate how they come about. */
const READING: Record<
  AttributionMode,
  Record<AttributionConservation, { reading: string; working?: string }>
> = {
  change: {
    additive: { reading: `各分组的${contribution}相加，等于总变化。` },
    ratio_bennet: {
      reading: `${contribution}是这个分组把整体拉高或拉低了多少，相加等于总变化。`,
      working: `${contribution} = ${rate_effect} + ${mix_effect}。${rate_effect}来自分组数值的变化，${mix_effect}来自分组${weight}的变化。`,
    },
    non_partitioning: { reading: "各分组不能相加成总量，这里只并列各自的变化。" },
  },
  structure: {
    additive: { reading: "各分组相加，等于总量。" },
    ratio_bennet: {
      reading: `${deviation}是这个分组把整体拉高或拉低了多少，各分组正负相抵。`,
      working: `${deviation} = ${weight} ×（分组数值 − 整体数值）。`,
    },
    non_partitioning: { reading: "各分组不能相加成总量，这里只并列各自的数值。" },
  },
};
const SLICE_BADGE = { new: "新增", vanished: "消失" } as const;
const BAR = 10;
/** Beyond the figure and its bar; more than these need the wider of the two stacking widths. */
const MANY_COLUMNS = 3;

/**
 * A panel too narrow for its columns sets a row in two lines, the name over its bar and the figure
 * over its share, and keeps the other columns for a third line that is asked for. No column is ever
 * cut off: with the working open there are more of them, and the lines stack sooner. The rows share
 * the columns of the table, so that all bars start from one line.
 */
const NARROW = {
  table: "pa-stacked:grid pa-stacked:grid-cols-[minmax(0,1fr)_auto] pa-stacked:gap-x-4",
  body: "pa-stacked:contents",
  row: "pa-stacked:col-span-2 pa-stacked:grid pa-stacked:grid-cols-subgrid",
  name: "pa-stacked:col-start-1 pa-stacked:row-start-1 pa-stacked:w-auto pa-stacked:pr-0",
  bar: "pa-stacked:col-start-1 pa-stacked:row-start-2 pa-stacked:min-w-0 pa-stacked:self-center",
  figure: "pa-stacked:col-start-2 pa-stacked:row-start-1 pa-stacked:pl-0",
  share: "pa-stacked:col-start-2 pa-stacked:row-start-2 pa-stacked:pl-0",
  others: "pa-stacked:col-span-2 pa-stacked:row-start-3 hidden pa-stacked:block",
} as const;

function columnClass(role: AttributionColumnRole, open: boolean): string {
  if (role === "share") return NARROW.share;
  return role === "working" && !open ? "hidden" : "pa-stacked:hidden";
}

function ContributionRows({
  title,
  table,
  shown,
  open,
}: {
  title: string;
  table: AttributionTable;
  /** Rows listed; the scale of the bars is that of all of them, so listing more moves none. */
  shown: number;
  /** The columns behind the figure are asked for. */
  open: boolean;
}) {
  const { figure, signed, columns, rows } = table;
  const sizes = rows.map((r) => r.size ?? 0);
  const extent = Math.max(...sizes.map(Math.abs)) || 1;
  const diverging = sizes.some((v) => v < 0);
  const number = "whitespace-nowrap pl-4 text-right";
  const others = columns.flatMap(({ role }, i) => (role === "share" ? [] : [i]));
  return (
    <table
      data-columns={open && columns.length > MANY_COLUMNS ? "many" : undefined}
      className={`w-full table-auto tabular-nums ${NARROW.table}`}
    >
      <thead className={`text-secondary ${NARROW.body}`}>
        <tr className={NARROW.row}>
          <th className={`whitespace-nowrap pb-1 text-left font-normal ${NARROW.name}`}>
            <span className="block truncate">{title}</span>
          </th>
          <th className="pa-stacked:hidden" />
          <th className={`pb-1 font-normal pa-stacked:pb-0 ${number} ${NARROW.figure}`}>
            {figure}
          </th>
          {columns.map((column) => (
            <th
              key={column.title}
              data-column={column.role}
              className={`pb-1 font-normal ${number} ${columnClass(column.role, open)}`}
            >
              {column.title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className={NARROW.body}>
        {rows.slice(0, shown).map(({ key, label, status, size, figure: text, sign, cells }) => (
          <tr
            key={key}
            data-slice={label}
            className={`hover:bg-trans-2 pa-stacked:py-1.5 ${NARROW.row}`}
          >
            <td className={`w-1 py-2 pr-4 pa-stacked:py-0 ${NARROW.name}`}>
              <span className="flex w-max items-center gap-1.5 pa-stacked:w-auto">
                <span
                  className="max-w-[clamp(10rem,28cqw,20rem)] truncate pa-stacked:max-w-none"
                  title={label}
                >
                  {label}
                </span>
                {status !== "active" && (
                  <span data-slice-status={status} className={tag}>
                    {SLICE_BADGE[status]}
                  </span>
                )}
              </span>
            </td>
            <td aria-hidden="true" className={`w-full min-w-20 ${NARROW.bar}`}>
              <DivergingBar
                value={size ?? 0}
                extent={extent}
                diverging={diverging}
                color={
                  signed || (size ?? 0) < 0
                    ? `var(--chart-${(size ?? 0) < 0 ? "negative" : "positive"})`
                    : "var(--blue-base)"
                }
                thickness={BAR}
              />
            </td>
            <td
              className={`font-book ${number} ${NARROW.figure} ${signed ? SIGN_TONE[sign] : "text-primary"}`}
            >
              {text}
            </td>
            {cells.map((cell, i) => (
              <td
                key={columns[i]!.title}
                className={`text-secondary ${number} ${columnClass(columns[i]!.role, open)}`}
              >
                {cell}
              </td>
            ))}
            {open && others.length > 0 && (
              <td data-line="others" className={`pt-0.5 text-2xs text-secondary ${NARROW.others}`}>
                {others.map((i) => (
                  <span key={columns[i]!.title} className="mr-3 inline-block">
                    {columns[i]!.title} {cells[i]}
                  </span>
                ))}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Breakdown({
  attribution,
  dimension,
  several,
}: {
  attribution: AttributionPayload;
  dimension: ExplainedDimension;
  /** Whether other dimensions break down the same figure. */
  several: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const id = useId();
  const { conservation, slices, total_slices } = dimension;
  // Asking for every slice of one dimension says nothing about the next.
  const place = `${attribution.run_id}/${dimension.key}`;
  const all = expanded === place;
  const shown = all ? slices.length : Math.min(slices.length, DEFAULT_ATTRIBUTION_SLICES);
  const more = slices.length > DEFAULT_ATTRIBUTION_SLICES;
  const { reading, working } = READING[attribution.mode][conservation];
  const table = attributionTable(attribution, dimension);
  // Without a working to explain, only a narrow panel has columns left to ask for.
  const values = table.columns.some(({ role }) => role === "values");
  return (
    <>
      <p
        data-conservation={conservation}
        className="flex flex-wrap items-center gap-x-2 text-secondary leading-5"
      >
        {reading}
        {isPercent(attribution.measure) && <span>pp 即百分点。</span>}
        {several && <span data-note="orthogonal">不同维度之间不能相加。</span>}
        {(working || values) && (
          <span className={working ? undefined : "hidden pa-stacked:inline"}>
            <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
              {working ? "怎么算的" : attribution.mode === "change" ? "两期数值" : "分组数值"}
            </DisclosureButton>
          </span>
        )}
      </p>
      <div id={id} className="space-y-2.5">
        {working && open && <p className="text-secondary">{working}</p>}
        <ContributionRows title={dimension.title} table={table} shown={shown} open={open} />
      </div>
      {(more || total_slices > shown) && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-secondary">
          {total_slices > shown
            ? `按大小列出前 ${shown} 项，共 ${total_slices} 项${conservation === "non_partitioning" ? "" : "；加总按全部分组核对"}。`
            : `共 ${total_slices} 项`}
          {more && (
            <button
              type="button"
              aria-expanded={all}
              aria-controls={id}
              onClick={() => setExpanded(all ? undefined : place)}
              className="cursor-pointer rounded-xs text-primary hover:text-interactive-strong pa-focus"
            >
              {all ? `收起至前 ${DEFAULT_ATTRIBUTION_SLICES} 项` : `展开全部 ${slices.length} 项`}
            </button>
          )}
        </p>
      )}
    </>
  );
}

const titles = (dimensions: readonly { title: string }[]) =>
  dimensions.map((d) => d.title).join("、");

/** Dimensions there is nothing to draw for, each with why. */
function Withheld({
  attribution: { dimensions, unexplored, redacted_dimensions: redacted = 0 },
}: {
  attribution: AttributionPayload;
}) {
  const left = (status: "protected" | "skipped") => {
    const byReason = new Map<string, AttributionDimension[]>();
    for (const d of dimensions)
      if (d.status === status) byReason.set(d.reason, [...(byReason.get(d.reason) ?? []), d]);
    return [...byReason];
  };
  return (
    <ul className="space-y-1 text-secondary empty:hidden">
      {left("protected").map(([reason, held]) => (
        <li key={reason} data-dimension-status="protected" className="flex items-start gap-1">
          <LockKeyhole aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
          <span>
            {titles(held)}：{reason}
          </span>
        </li>
      ))}
      {left("skipped").map(([reason, held]) => (
        <li key={reason} data-dimension-status="skipped">
          {titles(held)}：{reason}
        </li>
      ))}
      {unexplored.length > 0 && <li>另有未拆解的维度：{titles(unexplored)}</li>}
      {redacted > 0 && <li>另有 {redacted} 个维度因当前权限不再显示。</li>}
    </ul>
  );
}

/**
 * An attribution: what is broken down, then one dimension at a time. Every dimension accounts for
 * the whole on its own, so they are chosen between and never shown added up.
 */
export function AttributionPanel({
  attribution,
  onMeasure,
}: {
  attribution: AttributionPayload;
  /** Breaks down another measure of the card; left out, the measure is fixed. */
  onMeasure?: (measure: string) => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const { measure, measures, current_label, reference_label, dimensions } = attribution;
  const explained = dimensions.filter((d) => d.status === "explained");
  const dimension = explained.find((d) => d.key === chosen) ?? explained[0];
  const { total, change } = attributionHeadline(attribution);
  return (
    <div className="@container flex min-w-0 flex-col gap-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
        {onMeasure && measures.length > 1 ? (
          <MeasurePicker options={measures} active={measure} onChange={onMeasure} />
        ) : (
          <span className="text-secondary">{measureTitle(measure)}</span>
        )}
        <strong className="font-medium text-base text-primary tabular-nums">{total}</strong>
        {change && (
          <strong className={`font-medium text-base tabular-nums ${SIGN_TONE[change.sign]}`}>
            {change.text}
          </strong>
        )}
        <span className="text-secondary">
          {reference_label
            ? `${periodText(reference_label)} → ${periodText(current_label)}`
            : periodText(current_label)}
        </span>
      </div>
      {attribution.scope?.length ? (
        <p className="m-0 wrap-anywhere text-secondary">{dotted(attribution.scope)}</p>
      ) : null}
      {dimension ? (
        <>
          {explained.length > 1 && (
            <Segmented
              label="拆解维度，按分组间差异或集中程度排序"
              value={dimension.key}
              options={explained.map((d) => ({
                value: d.key,
                label: d.title,
                title: dimensionSignal(d, measure),
              }))}
              onChange={setChosen}
            />
          )}
          <Breakdown
            attribution={attribution}
            dimension={dimension}
            several={explained.length > 1}
          />
        </>
      ) : (
        <p className="text-primary">没有可以展示的分解维度。</p>
      )}
      <Withheld attribution={attribution} />
    </div>
  );
}

/** The attribution of a card inside it, from the moment it is asked for. */
export function AttributionSection({
  id,
  attribution,
  loading,
  error,
  onRetry,
  onMeasure,
}: {
  id: string;
  attribution?: AttributionPayload;
  loading: boolean;
  error?: string;
  onRetry: () => void;
  onMeasure: (measure: string) => void;
}) {
  return (
    <section
      id={id}
      aria-label="归因拆解"
      aria-busy={loading}
      data-attribution="panel"
      className="shrink-0 space-y-2 border-trans-10 border-t pt-3 text-xs"
    >
      {loading && (
        <p role="status" className="text-secondary">
          正在按维度拆解…
        </p>
      )}
      {error && <PanelError message={error} onRetry={onRetry} />}
      {attribution && <AttributionPanel attribution={attribution} onMeasure={onMeasure} />}
    </section>
  );
}
