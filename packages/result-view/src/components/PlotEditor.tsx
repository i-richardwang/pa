import {
  type ChartForm,
  measureSelectionIssue,
  measureTitle,
  type OutputColumn,
  type PlotLayer,
  type ResolvedPlot,
  type ResolvedSeriesMark,
  type SeriesMark,
} from "@pa/kernel/protocol";
import {
  BarChart3,
  ChartBarDecreasing,
  ChartLine,
  ChartNoAxesCombined,
  ChevronDown,
  Grid3X3,
} from "lucide-react";
import type { StageAction } from "../compiler/stage_presentation.ts";
import { CardPopup } from "./CardPopup.tsx";
import { CheckRow, quietButton, Segmented } from "./control_kit.tsx";

export const CHART_FORM_LABEL: Record<ChartForm, string> = {
  rank: "排行条",
  bar: "柱状图",
  line: "折线图",
  combo: "组合图",
  matrix: "透视表",
};

export const CHART_FORM_ICON: Record<ChartForm, typeof BarChart3> = {
  rank: ChartBarDecreasing,
  bar: BarChart3,
  line: ChartLine,
  combo: ChartNoAxesCombined,
  matrix: Grid3X3,
};

/** Compact bar/line switch for a series layer inside the plot editor popup. */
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

/** Unified chart form switcher shared across full cards, popups and compact frames. */
export function ChartFormSwitch({
  forms,
  value,
  onChange,
}: {
  forms: readonly ChartForm[];
  value: ChartForm;
  onChange: (form: ChartForm) => void;
}) {
  if (forms.length < 2) return null;
  return (
    <Segmented
      label="图型"
      value={value}
      options={forms.map((form) => ({ value: form, label: CHART_FORM_LABEL[form] }))}
      onChange={onChange}
    />
  );
}

/**
 * Multi-measure & chart-form editor: selects 1–4 compatible measures across at most 2 axes, lets
 * every series layer flip between bar and line, and offers the unified `ChartFormSwitch` at bottom.
 */
export function PlotEditor({
  options,
  activePlot,
  activeForm,
  availableForms,
  rememberedSelection,
  together,
  canEditMarks,
  dispatch,
}: {
  options: readonly OutputColumn[];
  activePlot: ResolvedPlot;
  activeForm: ChartForm;
  availableForms: readonly ChartForm[];
  /** Multi-layer selection remembered while temporarily viewing single-focus `rank` or `matrix`. */
  rememberedSelection: readonly PlotLayer[] | null;
  /** True only when every measure in the result can be plotted together in one chart. */
  together: boolean;
  /** True only when the current series chart has readable readings and allows per-layer mark edits. */
  canEditMarks: boolean;
  dispatch: (action: StageAction) => void;
}) {
  const byKey = new Map(options.map((col) => [col.key, col]));
  const drawnKeys =
    activePlot.kind === "series" ? activePlot.layers.map((l) => l.measure) : [activePlot.measure];
  const selectedCols = drawnKeys.flatMap((key) => {
    const col = byKey.get(key);
    return col ? [col] : [];
  });
  const allSelected =
    together && activePlot.kind === "series" && drawnKeys.length === options.length;
  const sole = drawnKeys.length === 1 ? byKey.get(drawnKeys[0]!) : undefined;
  const triggerText = allSelected
    ? "全部指标"
    : sole
      ? measureTitle(sole)
      : `已绘制 ${drawnKeys.length}/${options.length} 项`;
  const triggerLabel = `切换指标，当前为${triggerText}`;
  const isMatrix = activePlot.kind === "matrix";
  const isSingleFocus = activePlot.kind === "rank" || isMatrix;
  const firstIssue = isMatrix
    ? undefined
    : options
        .map((opt) =>
          drawnKeys.includes(opt.key) ? undefined : measureSelectionIssue(false, selectedCols, opt),
        )
        .find((issue) => issue !== undefined);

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
            onClick={() => dispatch({ type: "select_all_measures" })}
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
          const reason =
            isMatrix || checked ? undefined : measureSelectionIssue(false, selectedCols, option);
          const cannotUncheck = !isMatrix && checked && drawnKeys.length <= 1;
          const disabled = cannotUncheck || reason !== undefined;
          const layer =
            checked && activePlot.kind === "series"
              ? activePlot.layers.find((l) => l.measure === option.key)
              : undefined;
          return (
            <div key={option.key} className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <CheckRow
                  checked={checked}
                  disabled={disabled}
                  title={reason}
                  onToggle={() => dispatch({ type: "toggle_measure", key: option.key })}
                >
                  {title}
                </CheckRow>
              </div>
              {canEditMarks && layer && (
                <MarkSwitch
                  compact
                  measureName={title}
                  mark={layer.mark}
                  onChange={(next) =>
                    dispatch({ type: "set_layer_mark", key: option.key, mark: next })
                  }
                />
              )}
            </div>
          );
        })}
      </div>
      {isSingleFocus && rememberedSelection && rememberedSelection.length > 1 && (
        <p className="mt-1.5 px-1 text-2xs text-tertiary">
          已保留 {rememberedSelection.length} 项组合，切回柱状/折线/组合图可恢复
        </p>
      )}
      {firstIssue && (
        <p data-plot-limit className="mt-1.5 px-1 text-2xs text-secondary">
          {firstIssue}
        </p>
      )}
      {availableForms.length > 1 && (
        <div className="mt-2 flex items-center justify-between gap-2 border-trans-10 border-t px-1 pt-2">
          <span className="shrink-0 text-2xs text-secondary">图型</span>
          <ChartFormSwitch
            forms={availableForms}
            value={activeForm}
            onChange={(form) => dispatch({ type: "set_form", form })}
          />
        </div>
      )}
    </CardPopup>
  );
}
