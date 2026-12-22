import {
  type AttributionConservation,
  type AttributionDimension,
  type AttributionMode,
  type AttributionPayload,
  CONSERVATION_LABEL,
  type ExplainedDimension,
  ORTHOGONAL_DIMENSIONS_NOTE,
} from "@pa/kernel/protocol";
import { LockKeyhole } from "lucide-react";
import { useState } from "react";
import { RANK_ROW } from "../chart_config.ts";
import {
  type AttributionTable,
  attributionHeadline,
  attributionTable,
} from "../compiler/attribution_table.ts";
import { formatMeasureValue, SIGN_TONE } from "../compiler/format.ts";
import { pill, Segmented } from "./control_kit.tsx";

/** How the figures of a dimension are to be read. */
const READING: Record<AttributionMode, Record<AttributionConservation, string>> = {
  change: {
    additive: "各分组的贡献之和等于总变化。",
    ratio_bennet:
      "贡献 = 水平效应（分组自身比率的变化）+ 结构效应（分组权重的变化），各分组之和等于总变化。",
    non_partitioning: "各分组的数值不能相加成总量，这里只并列各自的变化。",
  },
  structure: {
    additive: "各分组的数值之和等于总量。",
    ratio_bennet:
      "拉动幅度 = 权重 ×（分组比率 − 整体比率），表示分组把整体拉高或拉低多少，各分组正负相抵。",
    non_partitioning: "各分组的数值不能相加成总量，这里只并列各自的数值。",
  },
};
const SLICE_BADGE = { new: "新增", vanished: "消失" } as const;

function ContributionRows({ title, table }: { title: string; table: AttributionTable }) {
  const { figure, signed, columns, rows } = table;
  const sizes = rows.map((r) => r.size ?? 0);
  const extent = Math.max(...sizes.map(Math.abs)) || 1;
  const diverging = signed || sizes.some((v) => v < 0);
  const origin = diverging ? 50 : 0;
  const number = "whitespace-nowrap pl-3 text-right";
  return (
    <div className="overflow-x-auto">
      <table className="w-full table-auto tabular-nums">
        <thead className="text-secondary">
          <tr>
            <th className="whitespace-nowrap pb-1.5 text-left font-normal">{title}</th>
            <th />
            <th className={`pb-1.5 font-normal ${number}`}>{figure}</th>
            {columns.map((column) => (
              <th key={column} className={`pb-1.5 font-normal ${number}`}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, status, size, figure: text, sign, cells }) => {
            const length = (Math.abs(size ?? 0) / extent) * (100 - origin);
            const negative = (size ?? 0) < 0;
            return (
              <tr key={key} data-slice={label} className="border-trans-10 border-t">
                <td className="w-1 py-1.5 pr-3">
                  <span className="flex items-center gap-1.5">
                    <span className="max-w-[min(25vw,10rem)] truncate" title={label}>
                      {label}
                    </span>
                    {status !== "active" && (
                      <span data-slice-status={status} className={`${pill} h-5 shrink-0 px-1.5`}>
                        {SLICE_BADGE[status]}
                      </span>
                    )}
                  </span>
                </td>
                <td aria-hidden="true" className="relative w-full min-w-20">
                  {diverging && (
                    <span className="absolute inset-y-0 left-1/2 z-1 border-gray-weak border-l" />
                  )}
                  {length > 0 && (
                    <span
                      data-bar={negative ? "negative" : "positive"}
                      className={`absolute top-1/2 -translate-y-1/2 ${
                        negative
                          ? "bg-chart-negative"
                          : signed
                            ? "bg-chart-positive"
                            : "bg-blue-base"
                      }`}
                      style={{
                        borderRadius: RANK_ROW.radius,
                        height: RANK_ROW.bar,
                        left: `${negative ? origin - length : origin}%`,
                        width: `${length}%`,
                      }}
                    />
                  )}
                </td>
                <td className={`font-book ${number} ${signed ? SIGN_TONE[sign] : "text-primary"}`}>
                  {text}
                </td>
                {cells.map((cell, i) => (
                  <td key={columns[i]} className={`text-secondary ${number}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Breakdown({
  attribution,
  dimension,
}: {
  attribution: AttributionPayload;
  dimension: ExplainedDimension;
}) {
  const { conservation, slices, total_slices, truncated } = dimension;
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-secondary">
        <span data-conservation={conservation} className={`${pill} text-primary`}>
          {CONSERVATION_LABEL[conservation]}
        </span>
        {READING[attribution.mode][conservation]}
      </p>
      <ContributionRows title={dimension.title} table={attributionTable(attribution, dimension)} />
      {truncated && (
        <p className="text-secondary">
          按大小列出前 {slices.length} 项，共 {total_slices} 项
          {conservation !== "non_partitioning" && "；加总按全部分组核对"}。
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
    <div className="flex min-w-0 flex-col gap-2.5 text-xs">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-secondary">{measure.title}</span>
        <strong className="font-medium text-base text-primary tabular-nums">{total}</strong>
        {change && (
          <strong className={`font-medium text-base tabular-nums ${SIGN_TONE[change.sign]}`}>
            {change.text}
          </strong>
        )}
        <span className="text-secondary">
          {reference_label ? `${reference_label} → ${current_label}` : current_label}
        </span>
      </div>
      {onMeasure && measures.length > 1 && (
        <Segmented
          label="归因指标"
          value={measure.key}
          options={measures.map(({ key, title }) => ({ value: key, label: title }))}
          onChange={onMeasure}
        />
      )}
      <p className="text-secondary">{ORTHOGONAL_DIMENSIONS_NOTE}</p>
      {dimension ? (
        <>
          <Segmented
            label="分解维度，按前三项贡献的集中度排序"
            value={dimension.key}
            options={explained.map(({ key, title, concentration_top3: top3 }) => ({
              value: key,
              label:
                top3 === null
                  ? title
                  : `${title} · 前三项 ${formatMeasureValue(top3, { quantity: "rate" })}`,
            }))}
            onChange={setChosen}
          />
          <Breakdown attribution={attribution} dimension={dimension} />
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
  onMeasure,
}: {
  id: string;
  attribution?: AttributionPayload;
  loading: boolean;
  error?: string;
  onMeasure: (measure: string) => void;
}) {
  return (
    <section
      id={id}
      aria-label="归因拆解"
      aria-busy={loading}
      data-attribution="panel"
      className="shrink-0 space-y-2 rounded-lg border border-trans-10 px-3 py-2 text-xs"
    >
      {loading && (
        <p role="status" className="text-secondary">
          正在按维度拆解…
        </p>
      )}
      {error && (
        <p role="alert" className="text-negative">
          {error}
        </p>
      )}
      {attribution && <AttributionPanel attribution={attribution} onMeasure={onMeasure} />}
    </section>
  );
}
