import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { BarChart3, Check, Grid3X3, Hash, SlidersHorizontal, Table2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { CardHost } from "../card_host.ts";
import {
  DEFAULT_TOP_CATEGORIES,
  DEFAULT_TREND_SERIES,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_TREND_SERIES,
  resultShape,
  stageModes,
  type ViewMode,
} from "../compiler/chart_decision.ts";
import { compileCrystalChart, compileCrystalMatrix } from "../compiler/crystal_chart.ts";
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

/**
 * The result itself: a KPI, a chart or a table, with the switches that only change how the same
 * rows are read. Nothing here asks the host for a new result except an organization drill.
 */
export function ChartStage({
  payload,
  host,
  compact,
  fill,
  mode: chosen,
  onModeChange,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  compact: boolean;
  fill: boolean;
  mode: ViewMode | undefined;
  onModeChange: (mode: ViewMode) => void;
}) {
  const [measureKey, setMeasureKey] = useState<string | undefined>(undefined);
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [selectedSeries, setSelectedSeries] = useState<string[] | undefined>(undefined);
  const [deltaOnly, setDeltaOnly] = useState<boolean | undefined>(undefined);
  const compiled = useMemo(
    () =>
      compileCrystalChart(payload, { measureKey, showAllCategories, selectedSeries, deltaOnly }),
    [payload, measureKey, showAllCategories, selectedSeries, deltaOnly],
  );
  const matrix = useMemo(
    () => (compiled === null ? compileCrystalMatrix(payload, measureKey) : null),
    [compiled, payload, measureKey],
  );
  const { modes, initial } = useMemo(
    () => stageModes(resultShape(payload), payload.view_spec.presentation?.default_view),
    [payload],
  );
  const drawable = compiled !== null || matrix !== null;
  const offered = drawable ? modes : modes.filter((m) => m !== "chart");
  const wanted = chosen ?? initial;
  const mode = offered.includes(wanted) ? wanted : (offered.find((m) => m !== "kpi") ?? "kpi");

  const busy = !!host.busy;
  const onDrill = payload.can_drilldown && !busy ? host.drilldown : undefined;
  const drill = busy ? undefined : orgDrill(payload, host);
  const onDrillGroup =
    drill && host.edit
      ? (value: string) => host.edit?.(drillPatch(payload, drill, value))
      : undefined;
  const dimensions = payload.columns.filter((c) => c.role === "dimension");
  const noReadings =
    mode === "chart" &&
    compiled?.chart.layout === "cartesian" &&
    compiled.chart.series.every((item) => item.values.every((v) => v === null));
  const measureOptions = compiled?.measureOptions ?? matrix?.measureOptions ?? [];
  const activeMeasureKey = compiled?.activeMeasureKey ?? matrix?.activeMeasure.key;
  const frame = `transition-opacity ${busy ? "opacity-60" : ""} ${fill ? "flex min-h-0 flex-1 flex-col" : ""}`;

  if (payload.rows.length === 0)
    return (
      <div className={frame}>
        <p className="py-6 text-center text-secondary text-xs">当前条件下没有结果</p>
      </div>
    );
  const ChartIcon = compiled ? BarChart3 : Grid3X3;
  return (
    <div className={`${frame} ${fill ? "gap-2" : "space-y-2"}`}>
      {(offered.length > 1 || measureOptions.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 basis-52 flex-wrap items-center gap-1">
            {mode === "chart" &&
              measureOptions.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  aria-pressed={m.key === activeMeasureKey}
                  onClick={() => {
                    setMeasureKey(m.key);
                    setDeltaOnly(undefined);
                  }}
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
                onClick={() => setDeltaOnly(!compiled.deltaOnly)}
                className={pillButton}
              >
                {compiled.deltaOnly ? "分组对比" : "显示差值"}
              </button>
            )}
            {mode === "chart" && compiled?.allSeriesNames && compiled.selectedSeriesNames && (
              <SeriesPicker
                allSeries={compiled.allSeriesNames}
                selectedSeries={compiled.selectedSeriesNames}
                onChange={setSelectedSeries}
              />
            )}
            {mode === "chart" && compiled?.totalCategories && (
              <button
                type="button"
                onClick={() => setShowAllCategories((v) => !v)}
                className={pillButton}
              >
                {showAllCategories
                  ? `收起为前 ${DEFAULT_TOP_CATEGORIES} 项`
                  : `展示全部 ${compiled.totalCategories} 项（当前前 ${compiled.shownCategories} 项）`}
              </button>
            )}
            {offered.length > 1 && (
              <fieldset
                aria-label="视图切换"
                className="m-0 inline-flex rounded-lg border border-trans-10 bg-surface-secondary p-0.5 text-2xs"
              >
                {offered.map((option) => {
                  const Icon = option === "chart" ? ChartIcon : MODE[option].icon;
                  const label = option === "chart" && !compiled ? "透视表" : MODE[option].label;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={mode === option}
                      onClick={() => onModeChange(option)}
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
        deltaOnly === undefined &&
        (compiled.totalCategories ?? compiled.chart.categories.length) >
          MAX_GROUPED_BAR_CATEGORIES && (
          <p className="shrink-0 text-2xs text-secondary" data-chart-hint="delta">
            分组超过 {MAX_GROUPED_BAR_CATEGORIES} 项，已改为按差值排列；可切回“分组对比”。
          </p>
        )}
      {noReadings && (
        <p className="shrink-0 py-2 text-center text-xs text-secondary">
          所选指标没有可绘制的数值，已展示表格。
        </p>
      )}
      {mode === "kpi" ? (
        <KpiStage payload={payload} compact={compact} fill={fill} onDrill={onDrill} />
      ) : mode === "chart" && compiled && !noReadings ? (
        <div
          data-stage="chart"
          data-chart-form={compiled.chart.form}
          className={fill ? "flex min-h-0 flex-1 flex-col" : undefined}
        >
          <ViewChartCanvas
            chart={compiled.chart}
            fill={fill}
            scene={compact ? "tile" : "card"}
            onLabelClick={drill && dimensions[0]?.key === drill.column ? onDrillGroup : undefined}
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
      ) : mode === "chart" && matrix ? (
        <MatrixStage
          payload={payload}
          matrix={matrix}
          fill={fill}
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
        />
      )}
    </div>
  );
}
