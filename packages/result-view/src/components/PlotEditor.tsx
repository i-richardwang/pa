import {
  MAX_MULTI_MEASURES,
  measureAxisCompatible,
  measureTitle,
  type OutputColumn,
  type PlotLayer,
  type PlotSpec,
  type PresentationCapabilities,
  type ResolvedPlot,
  type ResolvedSeriesMark,
  type SeriesMark,
} from "@pa/kernel/protocol";
import { BarChart3, ChartLine, ChevronDown } from "lucide-react";
import type { StageChoices } from "../compiler/stage_presentation.ts";
import { CardPopup } from "./CardPopup.tsx";
import { CheckRow, quietButton, Segmented } from "./control_kit.tsx";

export const PLOT_KIND_LABEL: Record<PlotSpec["kind"], string> = {
  series: "坐标图",
  rank: "排行条",
  matrix: "透视表",
};

/** Compact bar/line switch for a series layer, inline on the stage row or inside the plot popup. */
export function MarkSwitch({
  mark,
  onChange,
  measureName,
  compact = false,
}: {
  mark: ResolvedSeriesMark;
  onChange: (next: SeriesMark) => void;
  measureName?: string;
  compact?: boolean;
}) {
  const barLabel = measureName ? `将「${measureName}」设为柱状` : "柱状";
  const lineLabel = measureName ? `将「${measureName}」设为折线` : "折线";
  const base = compact
    ? "cursor-pointer rounded-sm px-1.5 py-0.5 text-2xs text-tertiary hover:text-primary aria-pressed:bg-trans-5 aria-pressed:font-book aria-pressed:text-primary pa-focus"
    : "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs text-secondary hover:bg-trans-5 hover:text-primary aria-pressed:bg-trans-5 aria-pressed:font-book aria-pressed:text-primary pa-focus";
  return (
    <fieldset
      aria-label={measureName ? `「${measureName}」图元` : "切换图元"}
      className="m-0 inline-flex shrink-0 items-center gap-0.5 border-0 p-0"
    >
      <button
        type="button"
        aria-label={barLabel}
        aria-pressed={mark === "bar"}
        title="柱状"
        onClick={() => onChange("bar")}
        className={base}
      >
        {!compact && <BarChart3 aria-hidden="true" className="size-3" />}
        {compact ? "柱" : "柱状"}
      </button>
      <button
        type="button"
        aria-label={lineLabel}
        aria-pressed={mark === "line"}
        title="折线"
        onClick={() => onChange("line")}
        className={base}
      >
        {!compact && <ChartLine aria-hidden="true" className="size-3" />}
        {compact ? "线" : "折线"}
      </button>
    </fieldset>
  );
}

/** Switches between the mathematically valid plot kinds for the current result shape. */
export function PlotKindSwitch({
  kinds,
  value,
  onChange,
}: {
  kinds: readonly PlotSpec["kind"][];
  value: PlotSpec["kind"];
  onChange: (kind: PlotSpec["kind"]) => void;
}) {
  if (kinds.length < 2) return null;
  return (
    <Segmented
      label="图型"
      value={value}
      options={kinds.map((kind) => ({ value: kind, label: PLOT_KIND_LABEL[kind] }))}
      onChange={onChange}
    />
  );
}

function preserveLayer(layer: { measure: string }, explicit?: readonly PlotLayer[]): PlotLayer {
  const mark = explicit?.find((e) => e.measure === layer.measure)?.mark;
  return mark ? { measure: layer.measure, mark } : { measure: layer.measure };
}

/**
 * Multi-measure & plot-kind editor for chart stage: selects up to 4 measures across at most 2
 * compatible units, lets each series layer flip between bar and line when order permits, and
 * offers valid plot kind switches at the bottom.
 */
export function PlotEditor({
  options,
  activePlot,
  explicitLayers,
  capabilities,
  together,
  onChange,
}: {
  options: readonly OutputColumn[];
  activePlot: ResolvedPlot;
  explicitLayers?: readonly PlotLayer[];
  capabilities: PresentationCapabilities;
  /** True only when every measure in the result can be plotted together in one chart. */
  together: boolean;
  onChange: (patch: StageChoices) => void;
}) {
  const byKey = new Map(options.map((col) => [col.key, col]));
  const drawnKeys =
    activePlot.kind === "series" ? activePlot.layers.map((l) => l.measure) : [activePlot.measure];
  const selectedCols = drawnKeys.flatMap((key) => {
    const col = byKey.get(key);
    return col ? [col] : [];
  });
  const allSelected = together && drawnKeys.length === options.length;
  const sole = drawnKeys.length === 1 ? byKey.get(drawnKeys[0]!) : undefined;
  const triggerText = allSelected
    ? "全部指标"
    : sole
      ? measureTitle(sole)
      : `已绘制 ${drawnKeys.length}/${options.length} 项`;
  const triggerLabel = `切换指标，当前为${triggerText}`;
  const isMatrix = activePlot.kind === "matrix";

  function toggleMeasure(option: OutputColumn) {
    if (isMatrix) {
      onChange({ mode: "chart", plot: { kind: "matrix", measure: option.key } });
      return;
    }
    const checked = drawnKeys.includes(option.key);
    if (checked) {
      if (drawnKeys.length <= 1 || activePlot.kind !== "series") return;
      const nextLayers = activePlot.layers
        .filter((l) => l.measure !== option.key)
        .map((l) => preserveLayer(l, explicitLayers));
      onChange({ mode: "chart", plot: { kind: "series", layers: nextLayers } });
      return;
    }
    if (activePlot.kind === "rank") {
      onChange({
        mode: "chart",
        plot: {
          kind: "series",
          layers: [{ measure: activePlot.measure }, { measure: option.key }],
        },
      });
      return;
    }
    const nextLayers = [
      ...activePlot.layers.map((l) => preserveLayer(l, explicitLayers)),
      { measure: option.key },
    ];
    onChange({ mode: "chart", plot: { kind: "series", layers: nextLayers } });
  }

  function setLayerMark(measureKey: string, mark: SeriesMark) {
    if (activePlot.kind !== "series") return;
    const nextLayers = activePlot.layers.map((l) =>
      l.measure === measureKey ? { measure: l.measure, mark } : preserveLayer(l, explicitLayers),
    );
    onChange({ mode: "chart", plot: { kind: "series", layers: nextLayers } });
  }

  function switchKind(kind: PlotSpec["kind"]) {
    if (kind === activePlot.kind) return;
    const lead = drawnKeys[0] ?? options[0]?.key;
    if (!lead) return;
    if (kind === "series") {
      onChange({ mode: "chart", plot: { kind: "series", layers: [{ measure: lead }] } });
    } else if (kind === "rank") {
      onChange({ mode: "chart", plot: { kind: "rank", measure: lead } });
    } else {
      onChange({ mode: "chart", plot: { kind: "matrix", measure: lead } });
    }
  }

  const hasIncompatible =
    !isMatrix &&
    options.some(
      (opt) => !drawnKeys.includes(opt.key) && !measureAxisCompatible(selectedCols, opt),
    );

  return (
    <CardPopup
      label={triggerLabel}
      title={triggerLabel}
      className="-ml-1.5 inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md px-1.5 text-primary text-xs hover:bg-trans-5 aria-expanded:bg-trans-5 pa-focus"
      trigger={
        <>
          <span className="truncate font-book">{triggerText}</span>
          {sole && options.length > 2 && (
            <span className="shrink-0 text-2xs text-tertiary tabular-nums">1/{options.length}</span>
          )}
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-tertiary" />
        </>
      }
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <span className="font-book text-2xs text-secondary">
          {isMatrix ? "透视指标" : "绘制指标"}
        </span>
        {together && (
          <button
            type="button"
            disabled={allSelected}
            onClick={() => onChange({ mode: "chart", plot: undefined })}
            className={quietButton}
          >
            全部指标
          </button>
        )}
      </div>
      <div className="pa-fade-y max-h-60 space-y-0.5 overflow-y-auto">
        {options.map((option) => {
          const title = measureTitle(option);
          const checked = drawnKeys.includes(option.key);
          const compatible = isMatrix || checked || measureAxisCompatible(selectedCols, option);
          const cannotUncheck = !isMatrix && checked && drawnKeys.length <= 1;
          const disabled = cannotUncheck || !compatible;
          const reason = !compatible
            ? selectedCols.length >= MAX_MULTI_MEASURES
              ? `最多同图 ${MAX_MULTI_MEASURES} 项指标`
              : "一张图最多两种量纲"
            : undefined;
          const layer =
            checked && activePlot.kind === "series"
              ? activePlot.layers.find((l) => l.measure === option.key)
              : undefined;
          const canFlipMark = Boolean(layer && capabilities.line_allowed);
          return (
            <div key={option.key} className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <CheckRow
                  checked={checked}
                  disabled={disabled}
                  title={reason}
                  onToggle={() => toggleMeasure(option)}
                >
                  {title}
                </CheckRow>
              </div>
              {canFlipMark && layer && (
                <MarkSwitch
                  compact
                  measureName={title}
                  mark={layer.mark}
                  onChange={(next) => setLayerMark(option.key, next)}
                />
              )}
            </div>
          );
        })}
      </div>
      {hasIncompatible && (
        <p data-plot-limit className="mt-1.5 px-1 text-2xs text-secondary">
          {selectedCols.length >= MAX_MULTI_MEASURES
            ? `最多同图 ${MAX_MULTI_MEASURES} 项指标`
            : "一张图最多两种量纲，其余不兼容指标暂不可叠加"}
        </p>
      )}
      {capabilities.kinds.length > 1 && (
        <div className="mt-2 flex items-center justify-between gap-2 border-trans-10 border-t pt-2 px-1">
          <span className="shrink-0 text-2xs text-secondary">图型</span>
          <PlotKindSwitch
            kinds={capabilities.kinds}
            value={activePlot.kind}
            onChange={switchKind}
          />
        </div>
      )}
    </CardPopup>
  );
}
