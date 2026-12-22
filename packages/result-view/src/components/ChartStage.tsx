import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { BarChart3, Check, Grid3X3, Hash, SlidersHorizontal, Table2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { CardHighlightCell, CardHost } from "../card_host.ts";
import {
  DEFAULT_TOP_CATEGORIES,
  DEFAULT_TREND_SERIES,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_TREND_SERIES,
} from "../compiler/chart_decision.ts";
import type { CompiledCrystalChart } from "../compiler/crystal_chart.ts";
import {
  resolveStagePresentation,
  type ScopedChoices,
  type StageChoices,
  type StagePresentation,
  scopeChoices,
} from "../compiler/stage_presentation.ts";
import { drillPatch, orgDrill } from "../view_edit.ts";
import { CardPopup } from "./CardPopup.tsx";
import { CheckRow, field, pillButton, quietButton, SearchField } from "./control_kit.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import { KpiStage } from "./KpiStage.tsx";
import { MatrixStage } from "./MatrixStage.tsx";
import { TableStage } from "./TableStage.tsx";
import { drillCell } from "./ValueCell.tsx";

function SeriesPicker({
  allSeries,
  selectedSeries,
  onChange,
}: {
  allSeries: readonly string[];
  selectedSeries: readonly string[];
  onChange: (next: string[] | undefined) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const needle = keyword.trim().toLowerCase();
  const visible = needle
    ? allSeries.filter((name) => name.toLowerCase().includes(needle))
    : allSeries;
  return (
    <CardPopup
      className={pillButton}
      label="选择趋势对比项"
      trigger={
        <>
          <SlidersHorizontal />
          对比项 {selectedSeries.length}/{allSeries.length}
        </>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-book text-2xs text-primary">最多同时对比 {MAX_TREND_SERIES} 项</span>
        <button type="button" onClick={() => onChange(undefined)} className={quietButton}>
          重置前 {DEFAULT_TREND_SERIES} 项
        </button>
      </div>
      <SearchField
        label="搜索对比项"
        placeholder="搜索名称…"
        value={keyword}
        onChange={setKeyword}
        className={`${field} mb-2`}
      />
      <div className="max-h-56 space-y-0.5 overflow-y-auto">
        {visible.map((name) => {
          const checked = selectedSeries.includes(name);
          return (
            <CheckRow
              key={name}
              checked={checked}
              disabled={
                checked ? selectedSeries.length <= 1 : selectedSeries.length >= MAX_TREND_SERIES
              }
              onToggle={() =>
                onChange(
                  checked ? selectedSeries.filter((s) => s !== name) : [...selectedSeries, name],
                )
              }
            >
              {name}
            </CheckRow>
          );
        })}
        {visible.length === 0 && (
          <p className="py-3 text-center text-2xs text-secondary">没有匹配项</p>
        )}
      </div>
    </CardPopup>
  );
}

const MODE = {
  kpi: { label: "指标卡", icon: Hash },
  chart: { label: "图表", icon: BarChart3 },
  table: { label: "表格", icon: Table2 },
} as const;

const UNDRAWABLE: Record<NonNullable<CompiledCrystalChart["undrawable"]>, string> = {
  no_readings: "所选指标没有可绘制的数值，已展示表格。",
  one_clock: "所选指标或对比项只有一个时点有数值，画不成趋势，已展示表格。",
};

/** 磁贴随框架压缩；全屏时舞台保住可读高度，放不下的部分由卡片滚动。图表的下限含图例、开关与脚注。 */
const FULLSCREEN_FLOOR: Record<StagePresentation["shown"], string> = {
  empty: "",
  kpi: "",
  chart: "min-h-96",
  matrix: "min-h-64",
  table: "min-h-64",
};

export interface Stage {
  presentation: StagePresentation;
  choices: StageChoices;
  choose: (patch: StageChoices) => void;
}

/** The stage of one card: what it shows, and the reader's choices behind it. */
export function useStage(payload: CrystalBoxPayload): Stage {
  const [held, setHeld] = useState<ScopedChoices | null>(null);
  const choices = scopeChoices(payload, held);
  if (held && choices !== held) setHeld(choices);
  const { mode, measureKey, showAllCategories, selectedSeries, deltaOnly } = choices;
  const presentation = useMemo(
    () =>
      resolveStagePresentation(payload, {
        mode,
        measureKey,
        showAllCategories,
        selectedSeries,
        deltaOnly,
      }),
    [payload, mode, measureKey, showAllCategories, selectedSeries, deltaOnly],
  );
  return {
    presentation,
    choices,
    choose: (patch) => setHeld((now) => ({ ...scopeChoices(payload, now), ...patch })),
  };
}

/**
 * The result itself: a KPI, a chart or a table, with the switches that only change how the same
 * rows are read. Nothing here asks the host for a new result except an organization drill.
 */
export function ChartStage({
  payload,
  host,
  compact,
  fill,
  stage,
  highlightedCell,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  compact: boolean;
  fill: boolean;
  stage: Stage;
  highlightedCell?: CardHighlightCell;
}) {
  const { presentation, choices, choose } = stage;
  const { modes, mode, shown, compiled, matrix } = presentation;

  const busy = !!host.busy;
  const onDrill = payload.can_drilldown && !busy ? host.drilldown : undefined;
  const drill = busy ? undefined : orgDrill(payload, host);
  const onDrillGroup =
    drill && host.edit
      ? (value: string) => host.edit?.(drillPatch(payload, drill, value))
      : undefined;
  const measureOptions = compiled?.measureOptions ?? matrix?.measureOptions ?? [];
  const activeMeasureKey = compiled?.activeMeasureKey ?? matrix?.activeMeasure.key;
  const floor = compact ? "min-h-0" : FULLSCREEN_FLOOR[shown];
  const frame = `transition-opacity ${busy ? "opacity-60" : ""} ${fill ? `flex flex-1 flex-col ${floor}` : ""}`;

  if (shown === "empty")
    return (
      <div className={frame}>
        <p className="py-6 text-center text-secondary text-xs">当前条件下没有结果</p>
      </div>
    );
  const ChartIcon = compiled ? BarChart3 : Grid3X3;
  return (
    <div className={`${frame} ${fill ? "gap-2" : "space-y-2"}`}>
      {(modes.length > 1 || measureOptions.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 basis-52 flex-wrap items-center gap-1">
            {mode === "chart" &&
              measureOptions.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  aria-pressed={m.key === activeMeasureKey}
                  onClick={() => choose({ measureKey: m.key, deltaOnly: undefined })}
                  className={`${pillButton} aria-pressed:border-trans-20 aria-pressed:bg-surface-secondary aria-pressed:font-book aria-pressed:text-primary`}
                >
                  {m.key === activeMeasureKey && <Check />}
                  {m.title}
                </button>
              ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {mode === "chart" && compiled?.deltaOnly !== undefined && (
              <button
                type="button"
                aria-pressed={compiled.deltaOnly}
                onClick={() => choose({ deltaOnly: !compiled.deltaOnly })}
                className={pillButton}
              >
                {compiled.deltaOnly ? "分组对比" : "显示差值"}
              </button>
            )}
            {mode === "chart" && compiled?.allSeriesNames && compiled.selectedSeriesNames && (
              <SeriesPicker
                allSeries={compiled.allSeriesNames}
                selectedSeries={compiled.selectedSeriesNames}
                onChange={(selectedSeries) => choose({ selectedSeries })}
              />
            )}
            {mode === "chart" && compiled?.totalCategories && (
              <button
                type="button"
                onClick={() => choose({ showAllCategories: !choices.showAllCategories })}
                className={pillButton}
              >
                {choices.showAllCategories
                  ? `收起为前 ${DEFAULT_TOP_CATEGORIES} 项`
                  : `展示全部 ${compiled.totalCategories} 项（当前前 ${compiled.shownCategories} 项）`}
              </button>
            )}
            {modes.length > 1 && (
              <fieldset
                aria-label="视图切换"
                className="m-0 inline-flex rounded-lg border border-trans-10 bg-surface-secondary p-0.5 text-2xs"
              >
                {modes.map((option) => {
                  const Icon = option === "chart" ? ChartIcon : MODE[option].icon;
                  const label = option === "chart" && !compiled ? "透视表" : MODE[option].label;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={mode === option}
                      onClick={() => choose({ mode: option })}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-secondary hover:text-primary aria-pressed:bg-surface-primary aria-pressed:font-book aria-pressed:text-primary pa-focus"
                    >
                      <Icon className="size-3.5" />
                      <span className={compact ? "sr-only" : undefined}>{label}</span>
                    </button>
                  );
                })}
              </fieldset>
            )}
          </div>
        </div>
      )}
      {mode === "chart" &&
        compiled?.deltaOnly &&
        choices.deltaOnly === undefined &&
        (compiled.totalCategories ?? compiled.chart.categories.length) >
          MAX_GROUPED_BAR_CATEGORIES && (
          <p className="shrink-0 text-2xs text-secondary" data-chart-hint="delta">
            分组超过 {MAX_GROUPED_BAR_CATEGORIES} 项，
            {compiled.rankedByDelta ? "已改为按差值大小排列" : "已改为显示差值，仍按视图的排序排列"}
            ；可切回“分组对比”。
          </p>
        )}
      {mode === "chart" && compiled?.undrawable && (
        <p
          className="shrink-0 py-2 text-center text-xs text-secondary"
          data-chart-hint="undrawable"
        >
          {UNDRAWABLE[compiled.undrawable]}
        </p>
      )}
      {shown === "kpi" ? (
        <KpiStage
          payload={payload}
          compact={compact}
          fill={fill}
          onDrill={onDrill}
          highlightedCell={highlightedCell}
        />
      ) : shown === "chart" && compiled ? (
        <div
          data-stage="chart"
          data-chart-form={compiled.chart.form}
          className={fill ? "flex min-h-0 flex-1 flex-col" : undefined}
        >
          <ViewChartCanvas
            chart={compiled.chart}
            fill={fill}
            scene={compact ? "tile" : "card"}
            highlightedCell={highlightedCell}
            onLabelClick={compiled.categoryColumn === drill?.column ? onDrillGroup : undefined}
            labelClickTitle={drill ? `下钻查看下级${drill.next.title}` : undefined}
            onPointClick={
              onDrill
                ? (point) => {
                    const row = payload.rows[point.row];
                    if (row) onDrill(drillCell(row, payload));
                  }
                : undefined
            }
          />
        </div>
      ) : shown === "matrix" && matrix ? (
        <MatrixStage
          payload={payload}
          matrix={matrix}
          fill={fill}
          highlightedCell={highlightedCell}
          onDrill={onDrill}
          orgDrill={drill}
          onDrillGroup={onDrillGroup}
        />
      ) : (
        <TableStage
          payload={payload}
          fill={fill}
          onDrill={onDrill}
          orgDrill={drill}
          onDrillGroup={onDrillGroup}
          copyText={host.copyText}
          highlightedCell={highlightedCell}
        />
      )}
    </div>
  );
}
