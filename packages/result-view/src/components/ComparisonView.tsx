import {
  type BaselineComparison,
  cellLabel,
  comparisonGaps,
  comparisonSides,
  type CrystalBoxPayload,
  type Definition,
  formatMeasureDelta,
  formatMeasureValue,
  measureTitle,
  type MetricChange,
  type OutputColumn,
  periodText,
  type QueryComparison,
  type QueryComparisonKind,
  type Scalar,
} from "@pa/kernel/protocol";
import { useId, useState } from "react";
import { DisclosureButton } from "./Disclosure.tsx";
import { PanelError } from "./PanelError.tsx";
import { DEPARTURE, MetricChanges } from "./RecipeDiffView.tsx";
import { gateText } from "./RunBasis.tsx";
import { SIGN_TONE } from "./sign_tone.ts";
import { MAX_RENDERED_ROWS } from "./table_view.ts";

const COMPARISON_LABEL: Record<QueryComparisonKind, string> = {
  yoy: "同比",
  mom: "环比",
  peer: "切片对照",
  baseline: "官方口径",
  latest: "版本对比",
  run: "历史运行",
};

export function compareSummary({ comparison, view_spec }: CrystalBoxPayload) {
  const spec = view_spec.compare_to;
  if (typeof spec === "object") {
    if ("shift" in spec)
      return "years" in spec.shift
        ? `${-spec.shift.years} 年前同期`
        : `${-spec.shift.months} 个月前`;
    if (spec.clock) return periodText(comparison?.reference_label ?? "指定时间");
  }
  return comparison && COMPARISON_LABEL[comparison.kind];
}

/** How far the metrics of a card are from their official parents, by the one furthest away. */
function departure(diffs: readonly MetricChange[]): string | undefined {
  const [only, ...others] = diffs;
  if (!only) return undefined;
  const furthest = (["calculation", "interface", "wording"] as const).find((equivalence) =>
    diffs.some(({ diff }) => diff.equivalence === equivalence),
  );
  const count = diffs.reduce((n, { diff }) => n + diff.changes.length, 0);
  const origin = others.length
    ? `含 ${diffs.length} 项派生指标`
    : `基于「${only.diff.base.title}」派生`;
  return `${origin} · ${count ? `${count} 处改动` : DEPARTURE[furthest ?? "identical"]}`;
}

export function DiffBanner({
  compact = false,
  diffs = [],
  reading,
  baseline,
}: {
  compact?: boolean;
  diffs?: readonly MetricChange[];
  /** The definition on show, which names the metrics called. */
  reading?: Definition;
  baseline?: { open: boolean; panelId: string; busy?: boolean; toggle: () => void };
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const told = departure(diffs);
  return (
    <section
      aria-label="派生来源"
      className={`shrink-0 text-secondary text-xs ${compact ? "pt-1.5" : ""}`}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {told && !compact && <p className="min-w-0 truncate leading-5">{told}</p>}
        {told && (
          <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
            {open ? "收起差异" : "查看差异"}
          </DisclosureButton>
        )}
        {baseline && (
          <DisclosureButton
            open={baseline.open}
            panelId={baseline.panelId}
            disabled={baseline.busy}
            onToggle={baseline.toggle}
          >
            {baseline.open ? "收起官方指标对比" : "对比官方指标"}
          </DisclosureButton>
        )}
      </div>
      {open && (
        <div id={id} className="mt-2 max-w-[72ch]">
          {compact && <p className="mb-1 leading-5">{told}</p>}
          <MetricChanges summaryOnly changes={diffs} reading={reading} />
        </div>
      )}
    </section>
  );
}

function keyLabel(
  keys: Record<string, Scalar>,
  columns: readonly OutputColumn[],
): string | undefined {
  const parts = columns.flatMap((c) =>
    Object.hasOwn(keys, c.key) ? [formatMeasureValue(keys[c.key] ?? null, c)] : [],
  );
  return parts.length ? parts.join(" · ") : undefined;
}

function ComparisonTable({
  payload,
  comparison,
}: {
  payload: CrystalBoxPayload;
  comparison: QueryComparison;
}) {
  const {
    deltas,
    overall_delta: overallDelta = [],
    suppressed_delta_count: suppressed,
  } = comparison;
  const { current: currentLabel, reference: referenceLabel } = comparisonSides(comparison);
  const columns = new Map(payload.columns.map((c) => [c.key, c]));
  const keyed = overallDelta.length > 0 || deltas.some((d) => Object.keys(d.key_values).length > 0);
  const pairs = comparison.measure_pairs;
  const names = new Map(
    pairs.map(({ current, reference }) => {
      const title =
        current.title === reference.title ? current.title : `${reference.title} → ${current.title}`;
      return [
        current.key,
        comparison.comparable ? measureTitle({ ...columns.get(current.key), title }) : title,
      ];
    }),
  );
  const named =
    pairs.length > 1 ||
    !!comparison.unpaired_measures ||
    pairs.some(({ current, reference }) => current.title !== reference.title);
  const sole = !named && pairs[0]?.current;
  const caption = sole && names.get(sole.key) !== sole.title && names.get(sole.key);
  const shown = new Set([...overallDelta, ...deltas].map((d) => d.measure_key));
  const missing = pairs.filter(
    ({ current, reference }) =>
      !shown.has(current.key) && (shown.size || current.title !== reference.title),
  );
  const rows = [
    ...overallDelta.map((d) => ({ d, overall: true, delta: formatMeasureDelta(d) })),
    ...deltas
      .slice(0, MAX_RENDERED_ROWS)
      .map((d) => ({ d, overall: false, delta: formatMeasureDelta(d) })),
  ];
  const relative = rows.some(({ delta }) => delta.change !== null);
  const gaps = comparisonGaps(
    comparison.comparable ? comparison : { unpaired_measures: comparison.unpaired_measures },
    currentLabel,
    referenceLabel,
  );
  return (
    <>
      {!comparison.comparable && (
        <p className="text-secondary">{comparison.note ?? "两侧结果无法逐行对齐"}</p>
      )}
      {missing.length > 0 && (
        <p className="text-secondary">
          {shown.size > 0 ? "未计算差值" : "对照 → 当前"}
          {missing.map(({ current }) => (
            <span className="block" key={current.key}>
              {names.get(current.key)}
            </span>
          ))}
        </p>
      )}
      {rows.length > 0 && (
        <div className="pa-fade-both max-h-72 overflow-auto">
          <table className="w-full border-separate border-spacing-0 whitespace-nowrap tabular-nums">
            {caption && <caption className="pb-1 text-left text-secondary">{caption}</caption>}
            <thead className="sticky top-0 z-10 bg-surface-primary text-secondary [&_th]:border-trans-10 [&_th]:border-b [&_th]:py-1.5 [&_th]:font-normal">
              <tr>
                {keyed && <th className="pr-3 text-left">分组</th>}
                {named && <th className="pr-3 text-left">指标</th>}
                <th className="px-3 text-right">{referenceLabel}</th>
                <th className="px-3 text-right">{currentLabel}</th>
                <th className="px-3 text-right">差值</th>
                {relative && <th className="pl-3 text-right">变化</th>}
              </tr>
            </thead>
            <tbody className="[&_td]:border-trans-5 [&_td]:border-b [&_td]:py-1.5">
              {rows.map(({ d, overall, delta }) => {
                const column = columns.get(d.measure_key) ?? d;
                const group = overall ? "整体" : keyLabel(d.key_values, payload.columns);
                const clocked = (label: string | undefined) =>
                  label && <span className="mr-1.5 text-secondary">{periodText(label)}</span>;
                return (
                  <tr
                    key={JSON.stringify([overall, d.key_values, d.measure_key, d.clock_label])}
                    data-delta={d.measure_key}
                    className={`text-primary ${overall ? "font-book" : ""}`}
                  >
                    {keyed && <td className="pr-3">{cellLabel(group)}</td>}
                    {named && <td className="pr-3">{names.get(d.measure_key)}</td>}
                    <td className="px-3 text-right">
                      {clocked(d.reference_clock_label)}
                      {formatMeasureValue(d.reference_value, column)}
                    </td>
                    <td className="px-3 text-right">
                      {clocked(d.clock_label)}
                      {formatMeasureValue(d.current_value, column)}
                    </td>
                    <td className={`px-3 text-right font-book ${SIGN_TONE[delta.sign]}`}>
                      {delta.diff}
                    </td>
                    {relative && (
                      <td className="pl-3 text-right text-secondary">{cellLabel(delta.change)}</td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {deltas.length > MAX_RENDERED_ROWS && (
        <p data-row-cap className="text-secondary">
          仅展示前 {MAX_RENDERED_ROWS} 项差值（共 {deltas.length} 项）。
        </p>
      )}
      {gaps && (
        <p data-comparison-gaps className="text-secondary">
          {gaps}
        </p>
      )}
      {comparison.comparable && suppressed > 0 && (
        <p data-baseline="suppressed" className="text-secondary">
          另有 {suppressed} 个单元格因最小样本量保护未计算差值。
        </p>
      )}
    </>
  );
}
export function ComparisonNotice({ comparison: c }: { comparison: QueryComparison }) {
  const gaps = comparisonGaps(c);
  return (
    <section
      data-comparison={c.kind}
      className="empty:hidden shrink-0 space-y-1 text-xs text-secondary"
    >
      {c.note && <p>{c.note}</p>}
      {gaps && <p data-comparison-gaps>{gaps}</p>}
      {c.suppressed_delta_count > 0 && (
        <p>{c.suppressed_delta_count} 个单元格受最小样本量保护，未计算差值。</p>
      )}
      {c.reference_publication_version && <p>对照数据版本 {c.reference_publication_version}</p>}
    </section>
  );
}

export function BaselinePanel({
  id,
  payload,
  baseline,
  loading,
  error,
  onRetry,
}: {
  id: string;
  payload: CrystalBoxPayload;
  baseline?: BaselineComparison | null;
  loading?: boolean;
  error?: string | null;
  onRetry: () => void;
}) {
  return (
    <section
      id={id}
      aria-label="官方指标对比"
      data-baseline="panel"
      className="shrink-0 space-y-2 text-xs"
    >
      {baseline && (
        <p className="text-secondary">
          {periodText(baseline.comparison.current_label)} 对比{" "}
          {periodText(baseline.comparison.reference_label)}
        </p>
      )}
      {loading && (
        <p role="status" className="text-secondary">
          正在计算官方指标…
        </p>
      )}
      {error && <PanelError message={error} onRetry={onRetry} />}
      {baseline?.comparison.reference_exclusions?.map((gate) => (
        <p key={JSON.stringify(gate)} className="text-secondary">
          官方 · {gateText(payload, gate, { reference: baseline.comparison })}
        </p>
      ))}
      {baseline && <ComparisonTable payload={payload} comparison={baseline.comparison} />}
    </section>
  );
}
