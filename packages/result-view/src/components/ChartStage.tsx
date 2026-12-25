import { type CrystalBoxPayload, isPercent, unitLabel } from "@pa/kernel/protocol";
import { Copy, Diff, SlidersHorizontal } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { CardHost } from "../card_host.ts";
import {
  DEFAULT_TOP_CATEGORIES,
  DEFAULT_TREND_SERIES,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_TREND_SERIES,
  type ViewMode,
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
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { CardPopup } from "./CardPopup.tsx";
import { CheckRow, chipButton, field, ListNote, quietButton, SearchField } from "./control_kit.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import { KpiStage } from "./KpiStage.tsx";
import { IconButton } from "./IconButton.tsx";
import { MatrixStage } from "./MatrixStage.tsx";
import { MeasureInfo, MeasureName, titledMeasure } from "./MeasureDefinition.tsx";
import { MeasurePicker } from "./MeasurePicker.tsx";
import { Receipt } from "./Receipt.tsx";
import { TableStage } from "./TableStage.tsx";
import type { TableView } from "./table_view.ts";
import { drillCell } from "./ValueCell.tsx";
import { viewOption, ViewSwitch } from "./ViewSwitch.tsx";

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
      className={`${chipButton} -mx-1.5 -my-1`}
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
      <div className="pa-fade-y max-h-56 space-y-0.5 overflow-y-auto">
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
        {visible.length === 0 && <ListNote>没有匹配项</ListNote>}
      </div>
    </CardPopup>
  );
}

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

export interface Stage {
  presentation: StagePresentation;
  choices: StageChoices;
  choose: (patch: StageChoices) => void;
  switchMode: (mode: ViewMode) => void;
}

/** The stage of one card: what it shows, and the reader's choices behind it. */
export function useStage(payload: CrystalBoxPayload): Stage {
  const [held, setHeld] = useState<ScopedChoices>(() => scopeChoices(payload, null));
  const choices = useMemo(() => scopeChoices(payload, held), [payload, held]);
  if (choices !== held) setHeld(choices);
  const presentation = useMemo(
    () => resolveStagePresentation(payload, choices),
    [payload, choices],
  );
  const choose = (patch: StageChoices) =>
    setHeld((now) => ({ ...now, focusLost: false, ...patch }));
  return {
    presentation,
    choices,
    choose,
    switchMode: (mode) =>
      choose(mode === "chart" ? presentation.drawing : { mode, measureKey: presentation.focus }),
  };
}

const deltaLabel = (deltaOnly: boolean) => (deltaOnly ? "分组对比" : "显示差值");

/** Whether a chart of both sides can draw their difference instead, and does. */
const deltaOnlyOf = ({ mode, compiled }: StagePresentation) =>
  mode === "chart" ? compiled?.deltaOnly : undefined;

/** The switches that change only how the rows on screen are read. */
export function StageSwitches({ stage: { presentation, choose, switchMode } }: { stage: Stage }) {
  const { modes, mode, compiled } = presentation;
  const deltaOnly = deltaOnlyOf(presentation);
  return (
    <>
      {deltaOnly !== undefined && (
        <button
          type="button"
          onClick={() => choose({ deltaOnly: !deltaOnly })}
          className={chipButton}
        >
          {deltaLabel(deltaOnly)}
        </button>
      )}
      <ViewSwitch modes={modes} mode={mode} matrix={!compiled} onChange={switchMode} />
    </>
  );
}

/**
 * What a tile lends its frame: the switches side by side, or behind one button where a finger
 * keeps them on screen for good and they would stand in the way of the title.
 */
function TileSwitches({ stage, onCopy }: { stage: Stage; onCopy?: () => void }) {
  const { presentation, choose } = stage;
  const { modes, mode, compiled } = presentation;
  const deltaOnly = deltaOnlyOf(presentation);
  const entries: MenuEntry[] = [
    ...(modes.length > 1 ? modes : []).map((option) => {
      const { label, icon: Icon } = viewOption(option, !compiled);
      return {
        key: option,
        label,
        icon: <Icon />,
        checked: option === mode,
        onSelect: () => stage.switchMode(option),
      };
    }),
    ...(deltaOnly === undefined
      ? []
      : [
          {
            key: "delta",
            label: deltaLabel(deltaOnly),
            icon: <Diff />,
            onSelect: () => choose({ deltaOnly: !deltaOnly }),
          },
        ]),
    ...(onCopy ? [{ key: "copy", label: "复制表格", icon: <Copy />, onSelect: onCopy }] : []),
  ];
  const { icon: Current } = viewOption(mode, !compiled);
  const folds = entries.length > 1;
  return (
    <>
      <div className={`flex items-center ${folds ? "pointer-coarse:hidden" : ""}`}>
        <StageSwitches stage={stage} />
        {onCopy && (
          <IconButton label="复制表格" onClick={onCopy}>
            <Copy />
          </IconButton>
        )}
      </div>
      {folds && (
        <div className="hidden pointer-coarse:block">
          <CardMenu
            label="显示方式"
            title="显示方式"
            align="end"
            className="grid size-7 cursor-pointer place-items-center rounded-md text-secondary hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus [&_svg]:size-4"
            trigger={<Current />}
            entries={entries}
          />
        </div>
      )}
    </>
  );
}

/**
 * The result itself: a KPI, a chart or a table, with what picks among its measures and series.
 * Nothing here asks the host for a new result except an organization drill.
 */
export function ChartStage({
  payload,
  host,
  compact,
  fill,
  switched = false,
  tools,
  stage,
  table,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  compact: boolean;
  fill: boolean;
  /** The switches stand among the card's controls already. */
  switched?: boolean;
  /** Where a tile's frame shows the switches; `undefined` leaves them on the stage itself. */
  tools?: HTMLElement | null;
  stage: Stage;
  table: TableView;
}) {
  const { presentation, choices, choose } = stage;
  const { modes, mode, shown, compiled, matrix } = presentation;
  const { copyText, edit, feedback } = host;

  const busy = !!host.busy;
  const onDrill = payload.can_drilldown && !busy ? host.drilldown : undefined;
  const drill = busy ? undefined : orgDrill(payload, host);
  const onDrillGroup =
    drill && host.edit
      ? (value: string) => host.edit?.(drillPatch(payload, drill, value))
      : undefined;
  const drawing = mode === "chart";
  const measureOptions = compiled?.measureOptions ?? matrix?.measureOptions ?? [];
  const activeMeasureKey = compiled ? compiled.activeMeasureKey : matrix?.activeMeasure.key;
  const measure = payload.columns.find((c) => c.key === activeMeasureKey);
  const unit = measure && !isPercent(measure) && unitLabel(measure);
  const floor = compact ? "min-h-0" : FULLSCREEN_FLOOR[shown];
  const frame = `transition-opacity ${busy ? "opacity-60" : ""} ${fill ? `flex flex-1 flex-col ${floor}` : ""}`;

  if (shown === "empty")
    return (
      <div className={`${frame} ${fill ? "justify-center" : ""}`}>
        <p className="py-6 text-center text-secondary text-xs">
          当前条件下没有结果
          {edit && !!payload.view_spec.filters?.length && "，可以移除筛选条件再看"}
        </p>
      </div>
    );

  const seriesPicker = drawing && compiled?.allSeriesNames && compiled.selectedSeriesNames && (
    <SeriesPicker
      allSeries={compiled.allSeriesNames}
      selectedSeries={compiled.selectedSeriesNames}
      onChange={(selectedSeries) => choose({ selectedSeries })}
    />
  );
  const picker =
    drawing &&
    (measureOptions.length > 1 ? (
      <>
        <MeasurePicker
          options={compiled?.together ? [ALL_MEASURES, ...measureOptions] : measureOptions}
          active={measure ?? ALL_MEASURES}
          onChange={(key) =>
            choose({ mode: "chart", measureKey: key || undefined, deltaOnly: undefined })
          }
        />
        {measure && <MeasureInfo payload={payload} column={measure} host={host} />}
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
    ));
  const search = shown === "table" && table.search && (
    <SearchField
      label="筛选表内数据"
      placeholder="筛选表内数据"
      value={table.search.value}
      onChange={table.search.onChange}
      className="h-7 w-44 min-w-0 rounded-md border border-trans-10 bg-transparent px-2 text-primary text-xs placeholder:text-tertiary pa-focus"
    />
  );
  // A tile keeps its switches in its frame, out of the way until they are reached for.
  const lent = compact && (
    <TileSwitches
      stage={stage}
      onCopy={shown === "table" && copyText ? () => void table.copy(copyText) : undefined}
    />
  );
  // The legend carries the picker; a choice that cannot be drawn has none, and is still to be undone.
  const strayPicker = shown !== "chart" && seriesPicker;
  const switches = !compact &&
    !switched &&
    (modes.length > 1 || deltaOnlyOf(presentation) !== undefined) && (
      <StageSwitches stage={stage} />
    );
  return (
    <div className={`relative ${frame} ${fill ? "" : "space-y-3"}`}>
      {compact && tools && createPortal(lent, tools)}
      {compact && tools === undefined && (
        <div className="pointer-events-none absolute top-0 right-0 z-20 flex items-center rounded-md bg-surface-primary opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/card:pointer-events-auto group-hover/card:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
          {lent}
        </div>
      )}
      {(picker || strayPicker || search || switches) && (
        <div
          className={`flex min-h-7 shrink-0 items-center gap-2 ${fill ? "mb-2" : ""}`}
          data-slot="stage-row"
        >
          <div className="flex min-w-0 flex-1 items-center">
            {picker &&
              measure &&
              payload.columns.filter((c) => c.role === "measure").length > 1 && (
                <span className="mr-1.5 shrink-0 text-2xs text-secondary">
                  {shown === "table" ? "所选指标" : compiled ? "仅绘制" : "仅展示"}
                </span>
              )}
            {picker || search}
          </div>
          {strayPicker}
          {switches}
        </div>
      )}
      {drawing &&
        compiled?.deltaOnly &&
        choices.deltaOnly === undefined &&
        (compiled.totalCategories ?? compiled.chart.categories.length) >
          MAX_GROUPED_BAR_CATEGORIES && (
          <p className="shrink-0 pb-1.5 text-2xs text-secondary" data-chart-hint="delta">
            分组超过 {MAX_GROUPED_BAR_CATEGORIES} 项，
            {compiled.rankedByDelta ? "按差值大小排列" : "显示差值，仍按视图的排序排列"}
          </p>
        )}
      {presentation.focusLost && (
        <p className="shrink-0 pb-1.5 text-2xs text-secondary" data-chart-hint="focus">
          所选指标已变更或无法绘制，已展示全部指标。
        </p>
      )}
      {presentation.chartUnavailable && (
        <p className="shrink-0 pb-1.5 text-2xs text-secondary" data-chart-hint="coverage">
          图表无法完整展示所选指标，已展示表格。
        </p>
      )}
      {drawing && compiled?.undrawable && (
        <p
          className="shrink-0 py-2 text-center text-xs text-secondary"
          data-chart-hint="undrawable"
        >
          {UNDRAWABLE[compiled.undrawable]}
        </p>
      )}
      {shown === "kpi" ? (
        <KpiStage payload={payload} compact={compact} fill={fill} host={host} onDrill={onDrill} />
      ) : shown === "chart" && compiled ? (
        <div
          data-stage="chart"
          data-chart-form={compiled.chart.form}
          className={fill ? "flex min-h-0 flex-1 flex-col" : undefined}
        >
          <ViewChartCanvas
            chart={compiled.chart}
            fill={fill}
            seriesPicker={seriesPicker}
            measureEntry={(key, entry) => (
              <MeasureName
                {...entry}
                payload={payload}
                column={payload.columns.find((c) => c.key === key)!}
                host={host}
              />
            )}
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
          {compiled.totalCategories !== undefined && (
            <p className="flex shrink-0 items-center gap-1.5 pt-1.5 text-2xs text-secondary">
              {choices.showAllCategories
                ? `共 ${compiled.totalCategories} 项`
                : `前 ${compiled.shownCategories} 项，共 ${compiled.totalCategories} 项`}
              <button
                type="button"
                onClick={() => choose({ showAllCategories: !choices.showAllCategories })}
                className="cursor-pointer rounded-xs text-primary hover:text-interactive-strong pa-focus"
              >
                {choices.showAllCategories
                  ? `收起为前 ${DEFAULT_TOP_CATEGORIES} 项`
                  : `展示全部 ${compiled.totalCategories} 项`}
              </button>
            </p>
          )}
        </div>
      ) : shown === "matrix" && matrix ? (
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
          tile={compact}
          view={table}
          host={host}
          onDrill={onDrill}
          orgDrill={drill}
          onDrillGroup={onDrillGroup}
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
