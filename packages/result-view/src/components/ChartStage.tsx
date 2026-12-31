import {
  type CrystalBoxPayload,
  DEFAULT_TOP_CATEGORIES,
  hasDrilldown,
  isPercent,
  MAX_GROUPED_BAR_CATEGORIES,
  type PresentationMode,
  scalarLabel,
  unitLabel,
} from "@pa/kernel/protocol";
import { useMemo, useState } from "react";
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
import { drillUnit, type DrillValue, type OrgDrill, resolveDrillTarget } from "../view_edit.ts";
import { SearchField } from "./control_kit.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import { chartColumn, type CardScene, type StageHeight } from "../scene.ts";
import { KpiStage } from "./KpiStage.tsx";
import { MatrixStage } from "./MatrixStage.tsx";
import { MeasureInfo, MeasureName, titledMeasure } from "./MeasureDefinition.tsx";
import { MeasurePicker } from "./MeasurePicker.tsx";
import { Receipt } from "./Receipt.tsx";
import { SeriesPicker, type Stage, StageSwitches, type ResultActions } from "./StageControls.tsx";
import { TableStage } from "./TableStage.tsx";
import type { TableView } from "./table_view.ts";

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

function stageLayout(
  scene: CardScene,
  shown: StagePresentation["shown"],
): { height: StageHeight; size: string } {
  if (scene.fullscreen) return { height: "fill", size: `flex-1 ${FULLSCREEN_FLOOR[shown]}` };
  if (scene.kind === "reading") return { height: "fill", size: "flex-1 min-h-0" };
  if (!scene.bounded) return { height: undefined, size: "" };
  // Only a canvas needs a drawing area. Bar charts can also fold into intrinsic-height rows.
  if (shown === "chart")
    return { height: "bounded", size: "has-[[data-slot=chart-canvas]]:basis-96" };
  if (shown === "kpi") return { height: "bounded", size: "" };
  return { height: "bounded", size: "flex-auto min-h-0 has-[[data-scroll-card]]:shrink-0" };
}

/** The stage of one card: what it shows, and the reader's orthogonal state behind it. */
export function useStage(payload: CrystalBoxPayload): Stage {
  const [held, setHeld] = useState<ScopedReadingSession>(() => scopeSession(payload, null));
  const scoped = useMemo(() => scopeSession(payload, held), [payload, held]);
  if (scoped !== held) setHeld(scoped);
  const presentation = useMemo(() => resolveStagePresentation(payload, scoped), [payload, scoped]);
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
    dispatch,
    switchMode: (mode: PresentationMode) => dispatch({ type: "switch_mode", mode }),
  };
}

/** Kept next to the query summary, including when an undrawable choice falls back to rows. */
export function stagePicker(
  payload: CrystalBoxPayload,
  busy: boolean | undefined,
  stage: Stage,
  inCaption: boolean,
  editor?: React.ReactNode,
) {
  const { presentation, dispatch } = stage;
  const { measureControl: control, compiled, shown } = presentation;
  if (control.kind !== "chart_measure" && control.kind !== "label") return null;
  const measure = control.column;
  // Multi-measure plots already name each measure in the legend.
  if (!measure && !editor) return null;
  const unit = measure && !isPercent(measure) && unitLabel(measure);
  const info = measure && (
    <span
      className={
        inCaption
          ? "opacity-0 group-hover/picker:opacity-100 group-focus-within/picker:opacity-100 pointer-coarse:opacity-100"
          : "contents"
      }
    >
      <MeasureInfo payload={payload} column={measure} />
    </span>
  );
  const picker =
    control.kind === "chart_measure" ? (
      <>
        {editor ??
          (measure && (
            <MeasurePicker
              disabled={busy}
              options={control.options}
              active={measure}
              onChange={(key) => dispatch({ type: "select_measure", key })}
            />
          ))}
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

export function ChartStage({
  payload,
  host,
  scene,
  summary,
  hasRecords,
  actions,
  canRemoveFilters,
  picker,
  tools,
  stage,
  table,
  drills = [],
  onDrillGroup,
}: {
  payload: CrystalBoxPayload;
  host: Pick<CardHost, "busy" | "drilldown" | "openRecordsLink" | "orgDirectory">;
  scene: CardScene;
  summary: boolean;
  hasRecords?: boolean;
  actions: ResultActions;
  canRemoveFilters?: boolean;
  picker?: React.ReactNode;
  /** Where a tile's frame shows the switches; `undefined` leaves them on the stage itself. */
  tools?: HTMLElement | null;
  stage: Stage;
  table: TableView;
  drills?: readonly OrgDrill[];
  onDrillGroup?: (drill: OrgDrill, value: DrillValue | null) => void;
}) {
  const embedded = scene.kind === "reading" && !scene.fullscreen;
  const { presentation, state, dispatch } = stage;
  const { mode, shown, compiled, matrix, capabilities } = presentation;
  const { height, size } = stageLayout(scene, shown);
  const fill = !!height;

  const busy = !!host.busy;
  const onDrill =
    !busy && hasDrilldown(payload) ? (host.drilldown ?? host.openRecordsLink) : undefined;
  const chartDrill = compiled
    ? drills.find((d) => d.column === compiled.categoryColumn)
    : undefined;
  const drawing = mode === "chart";
  const readable = capabilities.has_readable_figure;
  const frame = `transition-opacity ${busy ? "pa-refreshing" : ""} ${fill ? `flex flex-col ${size}` : ""}`;

  if (shown === "empty")
    return (
      <div className={`${frame} ${fill ? "justify-center" : ""}`}>
        <p className="py-6 text-center text-secondary text-xs">
          当前条件下没有结果
          {canRemoveFilters && "，可以移除筛选条件再看"}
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
  const search = table.search && (
    <SearchField
      label="筛选表内数据"
      placeholder="筛选表内数据"
      value={table.search.value}
      onChange={table.search.onChange}
      className="max-w-[236px]"
    />
  );
  const lent = embedded && (actions.display || actions.copyTable) && (
    <StageSwitches actions={actions} placement="reading" />
  );
  // Keep series selection reachable even when the selected series cannot be drawn.
  const strayPicker = shown !== "chart" && seriesPicker;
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
  const hasStageRow = Boolean(picker || strayPicker || search);
  const autoDeltaBanner = presentation.autoDelta;
  return (
    <div className={`relative ${frame} ${fill ? "" : "space-y-3"}`}>
      {lent && tools && createPortal(lent, tools)}
      {lent && tools === undefined && (
        <div className="pointer-events-none absolute top-0 right-0 z-20 flex items-center rounded-md bg-surface-primary opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/card:pointer-events-auto group-hover/card:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
          {lent}
        </div>
      )}
      {hasStageRow && (
        <div
          className={`flex min-h-7 shrink-0 flex-wrap items-center gap-2 ${fill && !embedded ? "mb-2" : ""}`}
          data-slot="stage-row"
        >
          {picker}
          {search}
          {search && table.rows.length === 0 && (
            <span role="status" className="text-secondary text-xs">
              没有匹配行
            </span>
          )}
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
          summary={summary}
          compact={embedded}
          fullscreen={scene.fullscreen}
          height={height}
          onDrill={onDrill}
          hasRecords={hasRecords}
          external={!host.drilldown && !!host.openRecordsLink}
        />
      ) : shown === "chart" && compiled ? (
        <div
          data-stage="chart"
          data-chart-form={compiled.chart.form}
          className={chartColumn(height)}
        >
          <ViewChartCanvas
            chart={compiled.chart}
            height={height}
            seriesPicker={seriesPicker}
            measureEntry={(key, entry) => (
              <MeasureName
                {...entry}
                payload={payload}
                column={payload.columns.find((c) => c.key === key)!}
              />
            )}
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
          onDrill={onDrill}
          drills={drills}
          onDrillGroup={onDrillGroup}
        />
      ) : (
        <TableStage
          payload={payload}
          fill={fill}
          tile={embedded}
          canExport={!!actions.exportCsv}
          preview={embedded && scene.frame === "compact"}
          view={table}
          host={host}
          onDrill={onDrill}
          drills={drills}
          onDrillGroup={onDrillGroup}
        />
      )}
      {embedded && (
        <div className="pointer-events-none absolute inset-x-0 bottom-1 z-30 flex justify-center">
          <Receipt>{table.notice}</Receipt>
        </div>
      )}
    </div>
  );
}
