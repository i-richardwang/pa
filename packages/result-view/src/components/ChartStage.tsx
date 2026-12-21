import { BarChart3, Grid3X3, Table2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
  compileCrystalChart,
  compileCrystalMatrix,
  DEFAULT_TOP_CATEGORIES,
} from "../compiler/crystal_chart.ts";
import { ViewChartCanvas } from "./EChart.tsx";
import { pill } from "./CardPopup.tsx";
import { drillCell } from "./ValueCell.tsx";
import { MatrixStage } from "./MatrixStage.tsx";
import { TableStage } from "./TableStage.tsx";
import { KpiStage } from "./KpiStage.tsx";
import { SeriesPicker } from "./CardControls.tsx";
import type { CrystalBoxCardProps } from "./CrystalBoxCard.tsx";

export function ChartStage({
  payload,
  variant,
  busy,
  onDrilldown,
  onDrillGroup,
  drillableDimension,
  fullscreen,
}: CrystalBoxCardProps) {
  const isTile = variant === "tile";
  const [viewMode, setViewMode] = useState<"chart" | "table">(
    payload.view_spec?.presentation?.default_view === "table" ? "table" : "chart",
  );
  const [measureKey, setMeasureKey] = useState<string | undefined>(undefined);
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [selectedSeries, setSelectedSeries] = useState<string[] | undefined>(undefined);

  const [deltaOnly, setDeltaOnly] = useState(false);
  const compiled = useMemo(
    () =>
      compileCrystalChart(payload, { measureKey, showAllCategories, selectedSeries, deltaOnly }),
    [payload, measureKey, showAllCategories, selectedSeries, deltaOnly],
  );
  const matrix = useMemo(
    () => (compiled === null ? compileCrystalMatrix(payload, measureKey) : null),
    [compiled, payload, measureKey],
  );
  const onDrill = payload.can_drilldown && !busy ? onDrilldown : undefined;
  const dimensions = payload.columns.filter((c) => c.role === "dimension");
  const preferred = payload.view_spec?.presentation?.default_view;
  const scalar =
    (payload.rows.length === 1 || preferred === "kpi") &&
    viewMode !== "table" &&
    payload.columns.some((c) => c.role === "measure") &&
    (preferred === "kpi" ||
      dimensions.length === 0 ||
      (dimensions.length === 1 && payload.view_spec?.limit === undefined));
  const showChart = !scalar && compiled !== null && viewMode === "chart";
  const noReadings =
    showChart &&
    compiled.chart.layout !== "rank" &&
    compiled.chart.model.legend.every((item) => item.values.every((v) => v === null));
  const showMatrix = !scalar && compiled === null && matrix !== null && viewMode === "chart";
  const stageMeasureOptions = compiled?.measureOptions ?? matrix?.measureOptions ?? [];
  const stageActiveMeasureKey = compiled?.activeMeasureKey ?? matrix?.activeMeasure.key;

  const canDrillRankLabel = Boolean(
    onDrillGroup &&
      drillableDimension &&
      dimensions.length === 1 &&
      dimensions[0]?.key === drillableDimension.columnKey,
  );
  return (
    <div className={`transition-opacity ${busy ? "opacity-60" : ""}`}>
      {payload.rows.length === 0 ? (
        <p className="py-6 text-center text-secondary text-xs">当前条件下没有结果</p>
      ) : scalar ? (
        <KpiStage payload={payload} compact={isTile} onDrill={onDrill} />
      ) : (
        <div className="space-y-2">
          {(compiled || matrix) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 basis-52 flex-wrap items-center gap-1">
                {viewMode === "chart" &&
                  stageMeasureOptions.map((m) => {
                    const active = m.key === stageActiveMeasureKey;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setMeasureKey(m.key);
                          setDeltaOnly(false);
                        }}
                        className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-2xs pa-focus ${
                          active
                            ? "border-trans-20 bg-surface-secondary font-book text-primary"
                            : "border-trans-10 text-secondary hover:bg-trans-5"
                        }`}
                      >
                        {m.title}
                      </button>
                    );
                  })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {showChart && compiled.categoricalComparison && (
                  <button
                    type="button"
                    aria-pressed={deltaOnly}
                    onClick={() => setDeltaOnly((v) => !v)}
                    className={`${pill} cursor-pointer pa-focus hover:bg-trans-5`}
                  >
                    {deltaOnly ? "分组对比" : "显示差值"}
                  </button>
                )}
                {showChart && compiled.allSeriesNames && compiled.selectedSeriesNames && (
                  <SeriesPicker
                    allSeries={compiled.allSeriesNames}
                    selectedSeries={compiled.selectedSeriesNames}
                    onChange={setSelectedSeries}
                  />
                )}
                {showChart &&
                  compiled.totalCategories &&
                  compiled.totalCategories > DEFAULT_TOP_CATEGORIES && (
                    <button
                      type="button"
                      onClick={() => setShowAllCategories((v) => !v)}
                      className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
                    >
                      {showAllCategories
                        ? `收起为前 ${DEFAULT_TOP_CATEGORIES} 项`
                        : `展示全部 ${compiled.totalCategories} 项（当前前 ${compiled.shownCategories} 项）`}
                    </button>
                  )}
                <fieldset
                  aria-label="视图切换"
                  className="m-0 inline-flex rounded-lg border border-trans-10 bg-surface-secondary p-0.5 text-2xs"
                >
                  <button
                    type="button"
                    aria-pressed={viewMode === "chart"}
                    onClick={() => setViewMode("chart")}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 pa-focus ${
                      viewMode === "chart"
                        ? "bg-surface-primary font-book text-primary"
                        : "text-secondary hover:text-primary"
                    }`}
                  >
                    {compiled ? (
                      <>
                        <BarChart3 className="size-3.5" />
                        <span className={isTile ? "sr-only" : undefined}>图表</span>
                      </>
                    ) : (
                      <>
                        <Grid3X3 className="size-3.5" />
                        <span className={isTile ? "sr-only" : undefined}>透视表</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === "table"}
                    onClick={() => setViewMode("table")}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 pa-focus ${
                      viewMode === "table"
                        ? "bg-surface-primary font-book text-primary"
                        : "text-secondary hover:text-primary"
                    }`}
                  >
                    <Table2 className="size-3.5" />
                    <span className={isTile ? "sr-only" : undefined}>
                      {compiled ? "表格" : "明细表"}
                    </span>
                  </button>
                </fieldset>
              </div>
            </div>
          )}
          {noReadings && (
            <p className="py-2 text-center text-xs text-secondary">
              所选指标没有可绘制的数值，已展示表格。
            </p>
          )}
          {showChart && !noReadings ? (
            <div data-stage="chart" data-chart-form={compiled.chart.form}>
              <ViewChartCanvas
                chart={compiled.chart}
                fullscreen={fullscreen}
                scene={isTile ? "tile" : "card"}
                maxHeight={showAllCategories ? 480 : undefined}
                onLabelClick={
                  canDrillRankLabel && drillableDimension && onDrillGroup
                    ? (label) => onDrillGroup(drillableDimension.columnKey, label)
                    : undefined
                }
                labelClickTitle={
                  canDrillRankLabel && drillableDimension
                    ? `下钻查看下级${drillableDimension.nextTitle}`
                    : undefined
                }
                onPointClick={
                  onDrill
                    ? (point) => {
                        const row = payload.rows[point.row];
                        if (row) onDrill(drillCell(row, payload));
                      }
                    : undefined
                }
                canOpenPoint={
                  onDrill ? (point) => point.row >= 0 && point.row < payload.rows.length : undefined
                }
              />
            </div>
          ) : showMatrix ? (
            <MatrixStage
              payload={payload}
              matrix={matrix}
              onDrill={onDrill}
              drillableDimension={drillableDimension}
              onDrillGroup={onDrillGroup}
            />
          ) : (
            <TableStage
              payload={payload}
              onDrill={onDrill}
              drillableDimension={drillableDimension}
              onDrillGroup={onDrillGroup}
            />
          )}
        </div>
      )}
    </div>
  );
}
