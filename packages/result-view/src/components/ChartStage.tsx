import {
  columnDrilldown,
  type CrystalBoxPayload,
  DEFAULT_TOP_CATEGORIES,
  hasDrilldown,
  isPercent,
  MAX_GROUPED_BAR_CATEGORIES,
  type PresentationMode,
  scalarLabel,
  unitLabel,
} from "@pa/kernel/protocol";
import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CardHost } from "../card_host.ts";
import type { CompiledCrystalChart } from "../compiler/crystal_chart.ts";
import {
  reduceSession,
  resolveStagePresentation,
  type ScopedReadingSession,
  scopeSession,
  type StageAction,
  type StagePresentation,
} from "../compiler/stage_presentation.ts";
import { useEscapeLayer } from "../theme/dismiss.ts";
import {
  allDrills,
  drillPatch,
  drillUnit,
  type DrillValue,
  type OrgDrill,
  resolveDrillTarget,
} from "../view_edit.ts";
import { primaryButton, quietButton, SearchField } from "./control_kit.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import type { ResultSurface } from "../scene.ts";
import { KpiStage } from "./KpiStage.tsx";
import { MatrixStage } from "./MatrixStage.tsx";
import { MeasureInfo, MeasureName, titledMeasure } from "./MeasureDefinition.tsx";
import { MeasurePicker } from "./MeasurePicker.tsx";
import { PlotEditor } from "./PlotEditor.tsx";
import { Receipt } from "./Receipt.tsx";
import { SeriesPicker, type Stage, StageSwitches, TileSwitches } from "./StageControls.tsx";
import { TableStage } from "./TableStage.tsx";
import { SEARCHABLE_ROWS, type TableView } from "./table_view.ts";
import type { ChartRecordPoint } from "./ViewModels.ts";

export { StageSwitches, type Stage };

const UNDRAWABLE: Record<NonNullable<CompiledCrystalChart["undrawable"]>, string> = {
  no_readings: "所选指标没有可绘制的数值，已展示表格。",
  one_clock: "所选指标或对比项只有一个时点有数值，画不成趋势，已展示表格。",
};

/** 瓦片随框架压缩；全屏时舞台保住可读高度，放不下的部分由卡片滚动。图表的下限含图例、开关与脚注。 */
const FULLSCREEN_FLOOR: Record<StagePresentation["shown"], string> = {
  empty: "",
  kpi: "",
  chart: "min-h-96",
  matrix: "min-h-64",
  table: "min-h-64",
};

/** What the measure picker calls all of them drawn together; no measure has an empty key. */
const ALL_MEASURES = { key: "", title: "全部指标" };

/** The stage of one card: what it shows, and the reader's orthogonal state behind it. */
export function useStage(payload: CrystalBoxPayload): Stage {
  const [held, setHeld] = useState<ScopedReadingSession>(() => scopeSession(payload, null));
  const scoped = useMemo(() => scopeSession(payload, held), [payload, held]);
  if (scoped !== held) setHeld(scoped);
  const presentation = useMemo(() => resolveStagePresentation(payload, scoped), [payload, scoped]);
  const canMultiMeasure = useMemo(() => {
    const { capabilities, activePlot } = presentation;
    return Boolean(
      activePlot &&
        !capabilities.single_measure_only &&
        capabilities.kinds.includes("series") &&
        capabilities.plottable_measures.length > 1,
    );
  }, [presentation]);
  const dispatch = (action: StageAction) =>
    setHeld((now) => {
      const base = scopeSession(payload, now);
      const { context, ...session } = base;
      const next = reduceSession(session, action, payload);
      return next === session ? base : { ...next, context };
    });
  return {
    presentation,
    state: scoped,
    canMultiMeasure,
    dispatch,
    switchMode: (mode: PresentationMode) => dispatch({ type: "switch_mode", mode }),
  };
}

/** Kept next to the query summary, including when an undrawable choice falls back to rows. */
export function stagePicker(
  payload: CrystalBoxPayload,
  host: CardHost,
  stage: Stage,
  inCaption = false,
) {
  const { presentation, canMultiMeasure, dispatch } = stage;
  const { mode, compiled, activePlot, activeForm, capabilities, matrix, shown } = presentation;
  if (mode !== "chart") return null;
  const readable = capabilities.has_readable_figure;
  const byKey = new Map(payload.columns.map((c) => [c.key, c]));
  const plottableColumns = capabilities.plottable_measures
    .flatMap((m) => {
      const col = byKey.get(m.key);
      return col ? [col] : [];
    })
    .toSorted(
      (a, b) =>
        Number(b.key === payload.primary_measure) - Number(a.key === payload.primary_measure),
    );
  const measureOptions = plottableColumns.length > 1 ? plottableColumns : [];
  const activeMeasureKey =
    compiled?.activeMeasureKey ??
    matrix?.activeMeasure.key ??
    (activePlot?.kind === "matrix" || activePlot?.kind === "rank"
      ? activePlot.measure
      : activePlot?.kind === "series" && activePlot.layers.length === 1
        ? activePlot.layers[0]!.measure
        : undefined);
  const measure = activeMeasureKey ? byKey.get(activeMeasureKey) : undefined;
  const unit = measure && !isPercent(measure) && unitLabel(measure);
  const info = measure && (
    <span
      className={
        inCaption
          ? "opacity-0 group-hover/picker:opacity-100 group-focus-within/picker:opacity-100 pointer-coarse:opacity-100"
          : "contents"
      }
    >
      <MeasureInfo payload={payload} column={measure} host={host} />
    </span>
  );
  const picker =
    readable && canMultiMeasure && activePlot && activeForm ? (
      <>
        <PlotEditor
          options={measureOptions}
          activePlot={activePlot}
          rememberedSelection={presentation.rememberedLayers}
          together={presentation.canDrawAllMeasures}
          canEditMarks={presentation.canEditMarks}
          dispatch={dispatch}
        />
        {info}
      </>
    ) : readable && measureOptions.length > 1 ? (
      <>
        <MeasurePicker
          options={
            presentation.canDrawAllMeasures ? [ALL_MEASURES, ...measureOptions] : measureOptions
          }
          active={measure ?? ALL_MEASURES}
          onChange={(key) =>
            dispatch(key ? { type: "select_measure", key } : { type: "select_all_measures" })
          }
        />
        {info}
      </>
    ) : (
      // The title often names the only measure already.
      measure &&
      (measure === titledMeasure(payload) ? (
        unit && <span className="text-secondary text-xs">单位 {unit}</span>
      ) : (
        <MeasureName
          payload={payload}
          column={measure}
          host={host}
          className="-mb-1 truncate pb-1 text-secondary text-xs"
        />
      ))
    );

  if (!picker) return null;
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1">
      {(!inCaption || shown === "table" || !compiled) &&
        measure &&
        payload.columns.filter((c) => c.role === "measure").length > 1 && (
          <span className="shrink-0 pl-1.5 text-secondary text-xs">
            {shown === "table" ? "所选指标" : compiled ? "仅绘制" : "仅展示"}
          </span>
        )}
      {picker}
    </div>
  );
}
/**
 * The result itself: a KPI, a chart or a table, with what picks among its measures and series.
 * Nothing here asks the host for a new result except an organization drill.
 */
export function ChartStage({
  payload,
  host,
  surface,
  fill,
  picker,
  tools,
  stage,
  table,
  highlighted: controlledHighlight,
  onDrillGroup: providedDrillGroup,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  surface: ResultSurface;
  fill: boolean;
  picker?: React.ReactNode;
  /** Where a tile's frame shows the switches; `undefined` leaves them on the stage itself. */
  tools?: HTMLElement | null;
  stage: Stage;
  table: TableView;
  /** Optional source row/cell to softly highlight on the active chart or matrix. */
  highlighted?: ChartRecordPoint | null;
  onDrillGroup?: (drill: OrgDrill, value: DrillValue | null) => void;
}) {
  const compact = surface !== "analysis";
  const stageRef = useRef<HTMLDivElement>(null);
  const { presentation, state, dispatch, switchMode } = stage;
  const { modes, mode, shown, compiled, matrix, capabilities } = presentation;
  const { copyText, edit, feedback } = host;

  const [localHighlight, setLocalHighlight] = useState<{
    runId: string;
    point: ChartRecordPoint;
  } | null>(null);
  const activeHighlight =
    controlledHighlight !== undefined
      ? controlledHighlight
      : localHighlight?.runId === payload.run_id
        ? localHighlight.point
        : null;
  const setHighlight = (point: ChartRecordPoint | null) =>
    setLocalHighlight(point ? { runId: payload.run_id, point } : null);
  useEscapeLayer(
    "highlight",
    activeHighlight !== null && controlledHighlight === undefined,
    stageRef,
    () => setHighlight(null),
  );

  const [tableSelection, setTableSelection] = useState<{
    runId: string;
    columns: string[];
  }>({ runId: payload.run_id, columns: [] });
  const plottableKeys = useMemo(
    () => new Set(capabilities.plottable_measures.map((m) => m.key)),
    [capabilities.plottable_measures],
  );
  const selectedColumns = useMemo(() => {
    if (tableSelection.runId !== payload.run_id) return [];
    return tableSelection.columns.filter((key) => plottableKeys.has(key));
  }, [tableSelection, payload.run_id, plottableKeys]);
  const setSelectedColumns = (next: string[] | ((prev: string[]) => string[])) =>
    setTableSelection((cur) => {
      const baseCols = cur.runId === payload.run_id ? cur.columns : [];
      return {
        runId: payload.run_id,
        columns: typeof next === "function" ? next(baseCols) : next,
      };
    });

  const busy = !!host.busy;
  const onDrill = hasDrilldown(payload) && !busy ? host.drilldown : undefined;
  const drills = busy ? [] : allDrills(payload, host);
  const onDrillGroup =
    drills.length > 0 && host.edit
      ? (providedDrillGroup ??
        ((drill: OrgDrill, value: DrillValue | null) =>
          host.edit?.(drillPatch(payload, drill, value, host.orgDirectory))))
      : undefined;
  const chartDrill = compiled
    ? drills.find((d) => d.column === compiled.categoryColumn)
    : undefined;
  const drawing = mode === "chart";
  const readable = capabilities.has_readable_figure;
  const floor = compact ? "min-h-0" : FULLSCREEN_FLOOR[shown];
  const frame = `transition-opacity ${busy ? "opacity-60" : ""} ${fill ? `flex flex-1 flex-col ${floor}` : ""}`;

  const canPlotFromTable =
    !compact &&
    readable &&
    shown === "table" &&
    capabilities.kinds.length > 0 &&
    capabilities.plottable_measures.length > 1 &&
    payload.rows.length >= 2;

  function plotSelectedColumns() {
    if (selectedColumns.length === 0) return;
    const keys = selectedColumns;
    setSelectedColumns([]);
    dispatch({ type: "plot_columns", keys });
  }

  if (shown === "empty")
    return (
      <div className={`${frame} ${fill ? "justify-center" : ""}`}>
        <p className="py-6 text-center text-secondary text-xs">
          当前条件下没有结果
          {edit && !!payload.view_spec.filters?.length && "，可以移除筛选条件再看"}
        </p>
      </div>
    );

  const seriesPicker = drawing &&
    readable &&
    compiled?.allSeriesOptions &&
    compiled.selectedSeriesKeys && (
      <SeriesPicker
        allSeries={compiled.allSeriesOptions}
        selectedSeries={compiled.selectedSeriesKeys}
        onChange={(selectedSeries) => dispatch({ type: "set_selected_series", selectedSeries })}
      />
    );
  // Full analysis can search individual comparison values. A short tile only needs a search
  // box when a filter is already active, including one entered while expanded.
  const search = shown === "table" &&
    table.search &&
    (!compact || table.projection.rows.length > SEARCHABLE_ROWS || !!table.search.value) && (
      <SearchField
        label="筛选表内数据"
        placeholder="筛选表内数据"
        value={table.search.value}
        onChange={table.search.onChange}
        className="max-w-[236px]"
      />
    );
  const tablePlotBar = canPlotFromTable && selectedColumns.length > 0 && (
    <div className="flex shrink-0 items-center gap-1.5" data-slot="table-plot-bar">
      <span className="text-2xs text-secondary tabular-nums">已选 {selectedColumns.length} 列</span>
      <button type="button" onClick={plotSelectedColumns} className={primaryButton}>
        绘图
      </button>
      <button type="button" onClick={() => setSelectedColumns([])} className={quietButton}>
        清除
      </button>
    </div>
  );
  const highlightBar = activeHighlight !== null && (
    <div className="flex shrink-0 items-center gap-1" data-slot="highlight-bar">
      {shown === "table" && modes.includes("chart") && (
        <button type="button" onClick={() => switchMode("chart")} className={quietButton}>
          在图中定位
        </button>
      )}
      <button type="button" onClick={() => setHighlight(null)} className={quietButton}>
        清除定位
      </button>
    </div>
  );
  // A tile keeps its switches in its frame, out of the way until they are reached for.
  // Consistent with CrystalBoxCard: hide switches and copy button when there are no readable figures.
  const lent = compact && readable && (
    <TileSwitches
      stage={stage}
      onCopy={shown === "table" && copyText ? () => void table.copy(copyText) : undefined}
    />
  );
  // Keep series selection reachable even when the selected series cannot be drawn.
  const strayPicker = shown !== "chart" && seriesPicker;
  const onLocateInTable = modes.includes("table")
    ? (point: ChartRecordPoint) => {
        setHighlight(point);
        switchMode("table");
      }
    : undefined;
  const onLocateInChart = modes.includes("chart")
    ? (point: ChartRecordPoint) => {
        setHighlight(point);
        switchMode("chart");
      }
    : undefined;
  const undrawableNotice =
    drawing && shown === "table"
      ? (presentation.notice ??
        (compiled?.undrawable ? UNDRAWABLE[compiled.undrawable] : undefined))
      : undefined;
  const categoryWindowBar = drawing && readable && compiled?.totalCategories !== undefined && (
    <p
      className="flex shrink-0 items-center gap-1.5 pt-1.5 text-2xs text-secondary"
      data-slot="category-window"
    >
      {state.viewport.showAllCategories
        ? `共 ${compiled.totalCategories} 项`
        : `前 ${compiled.shownCategories} 项，共 ${compiled.totalCategories} 项`}
      <button
        type="button"
        onClick={() =>
          dispatch({
            type: "set_show_all_categories",
            showAll: !state.viewport.showAllCategories,
          })
        }
        className="cursor-pointer rounded-xs text-primary hover:text-interactive-strong pa-focus"
      >
        {state.viewport.showAllCategories
          ? `收起为前 ${DEFAULT_TOP_CATEGORIES} 项`
          : `展示全部 ${compiled.totalCategories} 项`}
      </button>
    </p>
  );
  const hasStageRow = Boolean(picker || strayPicker || search || tablePlotBar || highlightBar);
  const autoDeltaBanner = presentation.autoDelta;
  return (
    <div ref={stageRef} className={`relative ${frame} ${fill ? "" : "space-y-3"}`}>
      {lent && tools && createPortal(lent, tools)}
      {lent && tools === undefined && (
        <div className="pointer-events-none absolute top-0 right-0 z-20 flex items-center rounded-md bg-surface-primary opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/card:pointer-events-auto group-hover/card:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
          {lent}
        </div>
      )}
      {hasStageRow && (
        <div
          className={`flex min-h-7 shrink-0 flex-wrap items-center gap-2 ${fill && !compact ? "mb-2" : ""}`}
          data-slot="stage-row"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1">{picker || search}</div>
          {tablePlotBar}
          {highlightBar}
          {strayPicker}
        </div>
      )}
      {autoDeltaBanner && (
        <p className="shrink-0 pb-1.5 text-2xs text-secondary" data-chart-hint="delta">
          分组超过 {MAX_GROUPED_BAR_CATEGORIES} 项，
          {compiled?.rankedByDelta ? "按差值大小排列" : "显示差值，仍按视图的排序排列"}
        </p>
      )}
      {presentation.focusLost && (
        <p className="shrink-0 pb-1.5 text-2xs text-secondary" data-chart-hint="focus">
          所选指标已变更或无法绘制，已展示全部指标。
        </p>
      )}
      {presentation.chartUnavailable && (
        <p className="shrink-0 pb-1.5 text-2xs text-secondary" data-chart-hint="coverage">
          {presentation.notice ?? "图表无法完整展示所选指标，已展示表格。"}
        </p>
      )}
      {undrawableNotice && (
        <div className="flex shrink-0 flex-col items-center py-2">
          <p className="text-center text-xs text-secondary" data-chart-hint="undrawable">
            {undrawableNotice}
          </p>
          {shown !== "chart" && categoryWindowBar}
        </div>
      )}
      {!undrawableNotice && shown !== "chart" && categoryWindowBar}
      {shown === "kpi" ? (
        <KpiStage
          payload={payload}
          summary={surface === "summary"}
          compact={compact}
          fill={fill}
          host={host}
          onDrill={onDrill}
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
            highlighted={activeHighlight}
            seriesPicker={seriesPicker}
            measureEntry={(key, entry) => (
              <MeasureName
                {...entry}
                payload={payload}
                column={payload.columns.find((c) => c.key === key)!}
                host={host}
              />
            )}
            onLocatePoint={onLocateInTable}
            onLabelClick={
              chartDrill && onDrillGroup ? (value) => onDrillGroup(chartDrill, value) : undefined
            }
            canClickNullLabel={Boolean(chartDrill?.allowNull)}
            labelClickTitle={
              chartDrill
                ? (category) => {
                    const value = drillUnit(category) ?? null;
                    const target = resolveDrillTarget(
                      payload,
                      chartDrill,
                      value,
                      host.orgDirectory,
                    );
                    return value === null
                      ? `下钻查看直属下级${target.title}`
                      : `下钻查看「${scalarLabel(value)}」下级${target.title}`;
                  }
                : undefined
            }
            onPointClick={
              onDrill
                ? (point) => {
                    if (columnDrilldown(payload, point.column))
                      onDrill({ measure: point.column, row: point.row });
                  }
                : undefined
            }
          />
          {categoryWindowBar}
        </div>
      ) : shown === "matrix" && matrix ? (
        <MatrixStage
          payload={payload}
          matrix={matrix}
          fill={fill}
          orgDirectory={host.orgDirectory}
          highlighted={activeHighlight}
          onLocatePoint={onLocateInTable}
          onDrill={onDrill}
          drills={drills}
          onDrillGroup={onDrillGroup}
        />
      ) : (
        <TableStage
          payload={payload}
          fill={fill}
          tile={compact}
          preview={surface === "compact"}
          view={table}
          host={host}
          onDrill={onDrill}
          drills={drills}
          onDrillGroup={onDrillGroup}
          selectableColumns={canPlotFromTable ? plottableKeys : undefined}
          selectedColumns={canPlotFromTable ? selectedColumns : undefined}
          singleMeasureOnly={capabilities.single_measure_only}
          onToggleColumn={
            canPlotFromTable
              ? (key) =>
                  setSelectedColumns((prev) =>
                    prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
                  )
              : undefined
          }
          highlighted={activeHighlight}
          onHighlight={setHighlight}
          onLocateCell={onLocateInChart}
        />
      )}
      {compact && (
        <div className="pointer-events-none absolute inset-x-0 bottom-1 z-30 flex justify-center">
          <Receipt>{table.notice || feedback?.notice}</Receipt>
        </div>
      )}
    </div>
  );
}
