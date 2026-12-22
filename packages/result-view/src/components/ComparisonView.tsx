import type {
  BaselineComparison,
  QueryComparison,
  CrystalBoxPayload,
  OutputColumn,
  Scalar,
} from "@pa/kernel/protocol";
import { ChevronDown, GitCompareArrows } from "lucide-react";
import { useId, useState } from "react";
import {
  cellLabel,
  formatMeasureDelta,
  formatMeasureValue,
  SIGN_TONE,
} from "../compiler/format.ts";

const textButton =
  "inline-flex shrink-0 cursor-pointer items-center gap-1 font-book pa-focus disabled:cursor-default disabled:opacity-50";

export function DiffBanner({
  diff,
  baselineOpen,
  baselinePanelId,
  busy,
  onCompareBaseline,
}: {
  diff: CrystalBoxPayload["diff"];
  baselineOpen: boolean;
  baselinePanelId: string;
  busy?: boolean;
  onCompareBaseline?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const changes = diff?.changed ? diff.changes : [];
  return (
    <section className="shrink-0 rounded-lg bg-blue-weaker px-3 py-2 text-blue-strong text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0">{diff?.changed ? diff.summary : "基于官方口径派生"}</p>
        <div className="flex shrink-0 items-center gap-3">
          {changes.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
              className={textButton}
            >
              查看变更（{changes.length}）
              <ChevronDown
                className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
              />
            </button>
          )}
          {onCompareBaseline && (
            <button
              type="button"
              aria-expanded={baselineOpen}
              aria-controls={baselinePanelId}
              disabled={busy}
              onClick={onCompareBaseline}
              className={textButton}
            >
              <GitCompareArrows className="size-3.5" />
              {baselineOpen ? "收起官方基线" : "对比官方基线"}
            </button>
          )}
        </div>
      </div>
      {open && (
        <ul id={id} className="mt-2 space-y-1">
          {changes.map((c) => (
            <li key={`${c.node_id}|${c.description}`} data-change={c.change}>
              {c.description}
            </li>
          ))}
        </ul>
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
    current_label,
    reference_label,
    deltas,
    overall_delta: overallDelta = [],
    suppressed_delta_count: suppressed,
  } = comparison;
  const currentLabel = [...current_label].length <= 14 ? current_label : "当前";
  const referenceLabel =
    comparison.kind === "baseline"
      ? "官方"
      : [...reference_label].length <= 14
        ? reference_label
        : "对照";
  const columns = new Map(payload.columns.map((c) => [c.key, c]));
  const keyed = overallDelta.length > 0 || deltas.some((d) => Object.keys(d.key_values).length > 0);
  const rows = [
    ...overallDelta.map((d) => ({ d, overall: true })),
    ...deltas.map((d) => ({ d, overall: false })),
  ];
  return (
    <>
      {!comparison.comparable && (
        <p className="text-secondary">{comparison.note ?? "两侧结果无法逐行对齐"}</p>
      )}
      {rows.length > 0 && (
        <div className="max-h-64 overflow-auto">
          <table className="w-full border-collapse tabular-nums">
            <thead className="sticky top-0 z-10 bg-surface-primary text-secondary">
              <tr>
                {keyed && <th className="py-1 pr-3 text-left font-book">分组</th>}
                <th className="py-1 pr-3 text-left font-book">指标</th>
                <th className="py-1 pr-3 text-right font-book">{referenceLabel}</th>
                <th className="py-1 pr-3 text-right font-book">{currentLabel}</th>
                <th className="py-1 pr-3 text-right font-book">差值</th>
                <th className="py-1 text-right font-book">变化</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ d, overall }) => {
                const column = columns.get(d.measure_key) ?? {
                  scalar: "number" as const,
                  quantity: d.quantity,
                };
                const delta = formatMeasureDelta(d);
                const group = overall ? "整体" : keyLabel(d.key_values, payload.columns);
                return (
                  <tr
                    key={JSON.stringify([overall, d.key_values, d.measure_key, d.clock_label])}
                    data-delta={d.measure_key}
                    className={
                      overall
                        ? "border-trans-10 border-t bg-surface-secondary font-book text-primary"
                        : "border-trans-10 border-t text-primary"
                    }
                  >
                    {keyed && <td className="py-1 pr-3">{cellLabel(group)}</td>}
                    <td className="py-1 pr-3">
                      {d.reference_measure_title && d.reference_measure_title !== d.measure_title
                        ? `${d.reference_measure_title} → ${d.measure_title}`
                        : d.measure_title}
                    </td>
                    <td className="py-1 pr-3 text-right">
                      {d.reference_clock_label && (
                        <span className="block text-secondary">{d.reference_clock_label}</span>
                      )}
                      {formatMeasureValue(d.reference_value, column)}
                    </td>
                    <td className="py-1 pr-3 text-right">
                      {d.clock_label && (
                        <span className="block text-secondary">{d.clock_label}</span>
                      )}
                      {formatMeasureValue(d.current_value, column)}
                    </td>
                    <td className={`py-1 pr-3 text-right font-book ${SIGN_TONE[delta.sign]}`}>
                      {delta.diff}
                    </td>
                    <td className="py-1 text-right text-secondary">{cellLabel(delta.change)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {comparison.truncated && <p className="text-secondary">仅显示前 {deltas.length} 项差值。</p>}
      {suppressed > 0 && (
        <p data-baseline="suppressed" className="text-secondary">
          另有 {suppressed} 个单元格因最小样本量保护未计算差值。
        </p>
      )}
    </>
  );
}
const comparisonTitles: Record<QueryComparison["kind"], string> = {
  yoy: "同比",
  mom: "环比",
  baseline: "官方基线对比",
  latest: "版本对比",
  run: "历史运行对比",
  peer: "切片对比",
};
export function ComparisonPanel({
  payload,
  comparison: c,
}: {
  payload: CrystalBoxPayload;
  comparison: QueryComparison;
}) {
  const title = comparisonTitles[c.kind];
  // The reader's own choice holds for one reference; a note that nothing aligns opens by itself.
  const reference = JSON.stringify([
    c.kind,
    c.reference_label,
    c.reference_publication_version,
    c.comparable,
  ]);
  const [choice, setChoice] = useState({ reference, open: !c.comparable });
  const open = choice.reference === reference ? choice.open : !c.comparable;
  const id = useId();
  return (
    <section
      aria-label={title}
      data-comparison={c.kind}
      className="shrink-0 space-y-2 rounded-lg border border-trans-10 px-3 py-2 text-xs"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setChoice({ reference, open: !open })}
        className="flex w-full cursor-pointer flex-wrap items-center gap-x-2 text-left text-secondary pa-focus"
      >
        <strong className="font-book text-primary">{title}</strong>
        <span>
          {c.current_label} − {c.reference_label}
        </span>
        <span>
          对照 {c.reference_row_count} 行
          {c.reference_publication_version && ` · 版本 ${c.reference_publication_version}`}
        </span>
        <ChevronDown
          className={`ml-auto size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div id={id} className="space-y-2">
          <ComparisonTable payload={payload} comparison={c} />
        </div>
      )}
    </section>
  );
}

export function BaselinePanel({
  id,
  payload,
  baseline,
  loading,
  error,
}: {
  id: string;
  payload: CrystalBoxPayload;
  baseline?: BaselineComparison | null;
  loading?: boolean;
  error?: string | null;
}) {
  return (
    <section
      id={id}
      aria-label="官方基线对比"
      data-baseline="panel"
      className="shrink-0 space-y-2 rounded-lg border border-trans-10 px-3 py-2 text-xs"
    >
      {baseline && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-secondary">
          <span aria-hidden="true" className="size-2 rounded-full bg-positive" />
          <span className="text-primary">{baseline.comparison.reference_label}</span>
          <span>对比</span>
          <span aria-hidden="true" className="size-2 rounded-full bg-blue-base" />
          <span className="text-primary">{baseline.comparison.current_label}</span>
        </p>
      )}
      {loading && (
        <p role="status" className="text-secondary">
          正在运行官方基线…
        </p>
      )}
      {error && (
        <p role="alert" className="text-negative">
          {error}
        </p>
      )}
      {baseline && <ComparisonTable payload={payload} comparison={baseline.comparison} />}
    </section>
  );
}
