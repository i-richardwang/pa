import {
  type ChartForm,
  type CrystalBoxPayload,
  measureSelectionIssue,
  measureTitle,
  type OutputColumn,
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
import { type ReactNode, useState } from "react";
import {
  type MeasureControl,
  planAction,
  type ReadingSession,
  type StageAction,
} from "../compiler/stage_presentation.ts";
import { CardPopup } from "./CardPopup.tsx";
import {
  CheckRow,
  chipButton,
  menuItem,
  PopupFooter,
  primaryButton,
  quietButton,
} from "./control_kit.tsx";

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
    ? "h-5 px-1.5 text-2xs pa-focus"
    : "inline-flex h-6 items-center gap-1 px-2 text-xs pa-focus";
  return (
    <fieldset
      aria-label={measureName ? `「${measureName}」图元` : "切换图元"}
      className="pa-segmented inline-flex shrink-0 items-center"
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

/** Choose measures and set marks for individual layers. The view menu owns the chart form. */
export function PlotEditor({
  control,
  disabled,
  dispatch,
}: {
  control: Extract<MeasureControl, { selection: "editor" }>;
  disabled: boolean;
  dispatch: (action: StageAction) => void;
}) {
  const {
    options,
    column: sole,
    activePlot,
    rememberedSelection,
    together,
    canEditMarks,
  } = control;
  const drawnKeys =
    activePlot.kind === "series" ? activePlot.layers.map((l) => l.measure) : [activePlot.measure];
  const allSelected =
    together && activePlot.kind === "series" && drawnKeys.length === options.length;
  const triggerText = allSelected
    ? "全部指标"
    : sole
      ? measureTitle(sole)
      : `已绘制 ${drawnKeys.length}/${options.length} 项`;
  const triggerLabel = `切换指标，当前为${triggerText}`;
  const isMatrix = activePlot.kind === "matrix";
  const groupLabel = isMatrix ? "透视指标" : "绘制指标";
  const isSingleFocus = activePlot.kind === "rank" || isMatrix;
  return (
    <CardPopup
      disabled={disabled}
      label={triggerLabel}
      title={triggerLabel}
      className="inline-flex min-h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md px-1.5 @max-sm:px-1 text-secondary text-xs hover:bg-trans-5 aria-expanded:bg-trans-5 pa-focus"
      trigger={
        <>
          <span className="truncate">{triggerText}</span>
          {sole && options.length > 2 && (
            <span className="shrink-0 text-2xs text-tertiary tabular-nums">1/{options.length}</span>
          )}
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-tertiary" />
        </>
      }
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <span className="font-book text-2xs text-secondary">{groupLabel}</span>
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
      <MeasureChoices
        options={options}
        selected={drawnKeys}
        single={isMatrix}
        label={groupLabel}
        onSelect={(key) => dispatch({ type: "toggle_measure", key })}
        extra={(option) => {
          const layer =
            canEditMarks &&
            activePlot.kind === "series" &&
            activePlot.layers.find((l) => l.measure === option.key);
          return (
            layer && (
              <MarkSwitch
                compact
                measureName={measureTitle(option)}
                mark={layer.mark}
                onChange={(mark) => dispatch({ type: "set_layer_mark", key: option.key, mark })}
              />
            )
          );
        }}
      />
      {isSingleFocus && rememberedSelection && rememberedSelection.length > 1 && (
        <p className="mt-1.5 px-1 text-2xs text-tertiary">
          已保留 {rememberedSelection.length} 项组合，切回柱状/折线/组合图可恢复
        </p>
      )}
    </CardPopup>
  );
}

function MeasureChoices({
  options,
  selected,
  single,
  label = "绘制指标",
  allowEmpty = false,
  onSelect,
  extra,
}: {
  options: readonly OutputColumn[];
  selected: readonly string[];
  single: boolean;
  label?: string;
  allowEmpty?: boolean;
  onSelect: (key: string) => void;
  extra?: (column: OutputColumn) => ReactNode;
}) {
  const list = "pa-fade-y max-h-60 space-y-0.5 overflow-y-auto";
  if (single) {
    const current = selected[0] ?? options[0]?.key;
    return (
      <div className={list} role="radiogroup" aria-label={label}>
        {options.map((option, i) => {
          const checked = selected.includes(option.key);
          return (
            // biome-ignore lint/a11y/useSemanticElements: 浮层用整行按钮管理单一 Tab 停靠点和方向键选中，避免加入宿主表单。
            <button
              type="button"
              key={option.key}
              role="radio"
              aria-checked={checked}
              tabIndex={current === option.key ? 0 : -1}
              className={`${menuItem} justify-start`}
              onClick={() => onSelect(option.key)}
              onKeyDown={(event) => {
                const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
                if (!step) return;
                event.preventDefault();
                const index = (i + step + options.length) % options.length;
                event.currentTarget.parentElement?.querySelectorAll("button")[index]?.focus();
                onSelect(options[index]!.key);
              }}
            >
              <span
                aria-hidden="true"
                className={`size-3.5 shrink-0 rounded-full ${checked ? "border-4 border-interactive-base" : "border border-trans-20"}`}
              />
              <span className="truncate">{measureTitle(option)}</span>
            </button>
          );
        })}
      </div>
    );
  }
  const columns = options.filter((col) => selected.includes(col.key));
  const choices = options.map((option) => {
    const checked = selected.includes(option.key);
    const reason = checked ? undefined : measureSelectionIssue(false, columns, option);
    return { option, checked, reason };
  });
  const issue = choices.find(({ reason }) => reason)?.reason;
  return (
    <>
      <div className={list}>
        {choices.map(({ option, checked, reason }) => (
          <div key={option.key} className="flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <CheckRow
                checked={checked}
                disabled={!!reason || (!allowEmpty && checked && selected.length === 1)}
                title={reason}
                onToggle={() => onSelect(option.key)}
              >
                {measureTitle(option)}
              </CheckRow>
            </div>
            {extra?.(option)}
          </div>
        ))}
      </div>
      {issue && (
        <p data-plot-limit className="mt-1.5 px-1 text-2xs text-secondary">
          {issue}
        </p>
      )}
    </>
  );
}

const PLOT_LABEL = "选择指标绘图";

interface TablePlotProps {
  payload: CrystalBoxPayload;
  state: ReadingSession;
  control: Extract<MeasureControl, { kind: "create_plot" }>;
  disabled: boolean;
  dispatch: (action: Extract<StageAction, { type: "plot_columns" }>) => void;
}

export function TablePlotPicker(props: TablePlotProps) {
  return (
    <CardPopup
      disabled={props.disabled}
      label={PLOT_LABEL}
      title={PLOT_LABEL}
      className={`${chipButton} @max-xl:justify-center @max-xl:w-7 pointer-coarse:@max-xl:w-9`}
      trigger={
        <>
          <BarChart3 aria-hidden="true" />
          <span className="@max-xl:sr-only">{PLOT_LABEL}</span>
        </>
      }
    >
      <TablePlotSelection {...props} />
    </CardPopup>
  );
}

function TablePlotSelection({ payload, state, control, disabled, dispatch }: TablePlotProps) {
  const single = control.selection === "single";
  const [keys, setKeys] = useState<string[]>([]);
  const action = { type: "plot_columns" as const, keys };
  const plan = keys.length ? planAction(payload, state, action) : undefined;
  return (
    <>
      <MeasureChoices
        options={control.options}
        selected={keys}
        single={single}
        allowEmpty
        onSelect={(key) =>
          setKeys(
            single ? [key] : keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key],
          )
        }
      />
      {(plan?.reason || plan?.notice) && (
        <p role="status" className="mt-1.5 px-1 text-2xs text-secondary">
          {plan.reason ?? plan.notice}
        </p>
      )}
      <PopupFooter note={single ? "单选指标" : `已选 ${keys.length} 项`}>
        <button
          type="button"
          className={primaryButton}
          disabled={disabled || !plan?.allowed}
          onClick={() => {
            if (!disabled && plan?.allowed) dispatch(action);
          }}
        >
          绘图
        </button>
      </PopupFooter>
    </>
  );
}
