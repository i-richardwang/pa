import {
  type CrystalBoxPayload,
  DEFAULT_TOP_CATEGORIES,
  DEFAULT_TREND_SERIES,
  isMultiClockStructure,
  isPercent,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_TREND_SERIES,
  type PlotSpec,
  scalarLabel,
  semanticDimensions,
  type SeriesMark,
  unitLabel,
} from "@pa/kernel/protocol";
import {
  BarChart3,
  ChartBarDecreasing,
  Copy,
  Diff,
  Grid3X3,
  SlidersHorizontal,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CardHost } from "../card_host.ts";
import type { ViewMode } from "../compiler/chart_decision.ts";
import type { CompiledCrystalChart } from "../compiler/crystal_chart.ts";
import {
  resolveStagePresentation,
  type ScopedChoices,
  type StageChoices,
  type StagePresentation,
  scopeChoices,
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
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { CardPopup } from "./CardPopup.tsx";
import {
  CheckRow,
  chipButton,
  field,
  ListNote,
  primaryButton,
  quietButton,
  SearchField,
} from "./control_kit.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import { IconButton } from "./IconButton.tsx";
import { KpiStage } from "./KpiStage.tsx";
import { MatrixStage } from "./MatrixStage.tsx";
import { MeasureInfo, MeasureName, titledMeasure } from "./MeasureDefinition.tsx";
import { MeasurePicker } from "./MeasurePicker.tsx";
import { MarkSwitch, PLOT_KIND_LABEL, PlotEditor, PlotKindSwitch } from "./PlotEditor.tsx";
import { Receipt } from "./Receipt.tsx";
import { TableStage } from "./TableStage.tsx";
import type { TableView } from "./table_view.ts";
import { drillCell } from "./ValueCell.tsx";
import type { ChartRecordPoint } from "./ViewModels.ts";
import { viewOption, ViewSwitch, type ViewVisual } from "./ViewSwitch.tsx";

function SeriesPicker({
  allSeries,
  selectedSeries,
  onChange,
}: {
  allSeries: readonly { key: string; label: string }[];
  selectedSeries: readonly string[];
  onChange: (next: string[] | undefined) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const needle = keyword.trim().toLowerCase();
  const visible = needle
    ? allSeries.filter((item) => item.label.toLowerCase().includes(needle))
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
        {visible.map((item) => {
          const checked = selectedSeries.includes(item.key);
          return (
            <CheckRow
              key={item.key}
              checked={checked}
              disabled={
                checked ? selectedSeries.length <= 1 : selectedSeries.length >= MAX_TREND_SERIES
              }
              onToggle={() =>
                onChange(
                  checked
                    ? selectedSeries.filter((s) => s !== item.key)
                    : [...selectedSeries, item.key],
                )
              }
            >
              {item.label}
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

const KIND_ICON: Record<PlotSpec["kind"], typeof BarChart3> = {
  series: BarChart3,
  rank: ChartBarDecreasing,
  matrix: Grid3X3,
};

export interface Stage {
  presentation: StagePresentation;
  choices: StageChoices;
  /** True when the chart stage exposes the multi-measure `PlotEditor` (which includes kind switching). */
  canMultiMeasure: boolean;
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
  const canMultiMeasure = useMemo(() => {
    const { capabilities, activePlot } = presentation;
    if (
      !activePlot ||
      !capabilities.kinds.includes("series") ||
      capabilities.plottable_measures.length <= 1
    ) {
      return false;
    }
    const dims = semanticDimensions(payload.columns, payload.rows);
    const singleMeasureOnly =
      Boolean(payload.comparison?.comparable) ||
      (isMultiClockStructure(payload) && dims.length === 1);
    return !singleMeasureOnly;
  }, [payload, presentation]);
  const choose = (patch: StageChoices) =>
    setHeld((now) => ({ ...now, focusLost: false, ...patch }));
  return {
    presentation,
    choices,
    canMultiMeasure,
    choose,
    switchMode: (mode) =>
      choose(mode === "chart" ? presentation.drawing : { mode, plot: presentation.retainedPlot }),
  };
}

const deltaLabel = (deltaOnly: boolean) => (deltaOnly ? "分组对比" : "显示差值");

/** Whether a chart of both sides can draw their difference instead, and does. */
const deltaOnlyOf = ({ mode, compiled }: StagePresentation) =>
  mode === "chart" ? compiled?.deltaOnly : undefined;

function viewVisual(presentation: StagePresentation): ViewVisual {
  const plot = presentation.activePlot ?? presentation.previewPlot;
  if (!plot) {
    return presentation.capabilities.kinds.includes("matrix") ? { plotKind: "matrix" } : {};
  }
  return {
    plotKind: plot.kind,
    isLine: plot.kind === "series" && plot.layers.every((layer) => layer.mark === "line"),
  };
}

function toggleDeltaPatch(presentation: StagePresentation): StageChoices | undefined {
  const { mode, compiled, activePlot } = presentation;
  if (mode !== "chart" || !compiled || compiled.deltaOnly === undefined) return undefined;
  const measure =
    compiled.activeMeasureKey ?? (activePlot?.kind === "rank" ? activePlot.measure : undefined);
  if (!measure) return undefined;
  return {
    plot: compiled.deltaOnly
      ? { kind: "series", layers: [{ measure }] }
      : { kind: "rank", measure, value: "delta" },
  };
}

function pickMeasurePatch(
  payload: CrystalBoxPayload,
  presentation: StagePresentation,
  key: string,
): StageChoices {
  if (!key) return { mode: "chart", plot: undefined };
  const { activePlot, capabilities, compiled } = presentation;
  const targetPaired = Boolean(
    payload.comparison?.comparable &&
      payload.comparison.measure_pairs.some((p) => p.current.key === key),
  );
  if (activePlot?.kind === "matrix" || (!compiled && capabilities.kinds.includes("matrix"))) {
    return { mode: "chart", plot: { kind: "matrix", measure: key } };
  }
  if (activePlot?.kind === "rank") {
    const value = activePlot.value === "delta" && targetPaired ? "delta" : undefined;
    return { mode: "chart", plot: { kind: "rank", measure: key, ...(value && { value }) } };
  }
  if (capabilities.kinds.includes("rank") && !compiled?.chart.temporal) {
    if (compiled?.deltaOnly === false && targetPaired) {
      return { mode: "chart", plot: { kind: "series", layers: [{ measure: key }] } };
    }
    return { mode: "chart", plot: { kind: "rank", measure: key } };
  }
  return { mode: "chart", plot: { kind: "series", layers: [{ measure: key }] } };
}

function switchKindPatch(
  presentation: StagePresentation,
  kind: PlotSpec["kind"],
): StageChoices | undefined {
  const { activePlot, compiled, matrix, capabilities } = presentation;
  const lead =
    compiled?.activeMeasureKey ??
    matrix?.activeMeasure.key ??
    (activePlot?.kind === "series" ? activePlot.layers[0]?.measure : activePlot?.measure) ??
    capabilities.plottable_measures[0]?.key;
  if (!lead) return undefined;
  if (kind === "series")
    return { mode: "chart", plot: { kind: "series", layers: [{ measure: lead }] } };
  if (kind === "rank") return { mode: "chart", plot: { kind: "rank", measure: lead } };
  return { mode: "chart", plot: { kind: "matrix", measure: lead } };
}

/** The switches that change only how the rows on screen are read. */
export function StageSwitches({
  stage: { presentation, canMultiMeasure, choose, switchMode },
  compact = false,
}: {
  stage: Stage;
  compact?: boolean;
}) {
  const { modes, mode, capabilities, activePlot } = presentation;
  const deltaOnly = deltaOnlyOf(presentation);
  const deltaPatch = toggleDeltaPatch(presentation);
  const showKindSwitch =
    mode === "chart" &&
    !canMultiMeasure &&
    capabilities.kinds.length > 1 &&
    activePlot !== undefined;
  const compactKindEntries: MenuEntry[] =
    compact && showKindSwitch && activePlot
      ? capabilities.kinds.flatMap((kind) => {
          const patch = switchKindPatch(presentation, kind);
          if (!patch) return [];
          const Icon = KIND_ICON[kind];
          return [
            {
              key: `kind:${kind}`,
              label: PLOT_KIND_LABEL[kind],
              icon: <Icon />,
              checked: activePlot.kind === kind,
              onSelect: () => choose(patch),
            },
          ];
        })
      : [];
  const ActiveKindIcon = activePlot ? KIND_ICON[activePlot.kind] : BarChart3;
  return (
    <>
      {showKindSwitch && activePlot && !compact && (
        <PlotKindSwitch
          kinds={capabilities.kinds}
          value={activePlot.kind}
          onChange={(kind) => {
            const patch = switchKindPatch(presentation, kind);
            if (patch) choose(patch);
          }}
        />
      )}
      {compactKindEntries.length > 1 && (
        <CardMenu
          label="图型"
          title="切换图型"
          align="end"
          className="grid size-7 cursor-pointer place-items-center rounded-md text-secondary hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus [&_svg]:size-4"
          trigger={<ActiveKindIcon />}
          entries={compactKindEntries}
        />
      )}
      {deltaOnly !== undefined && deltaPatch && (
        <button type="button" onClick={() => choose(deltaPatch)} className={chipButton}>
          {deltaLabel(deltaOnly)}
        </button>
      )}
      <ViewSwitch
        modes={modes}
        mode={mode}
        visual={viewVisual(presentation)}
        onChange={switchMode}
      />
    </>
  );
}

/**
 * What a tile lends its frame: the switches side by side, or behind one button where a finger
 * keeps them on screen for good and they would stand in the way of the title.
 */
function TileSwitches({ stage, onCopy }: { stage: Stage; onCopy?: () => void }) {
  const { presentation, canMultiMeasure, choose } = stage;
  const { modes, mode, capabilities, activePlot } = presentation;
  const visual = viewVisual(presentation);
  const deltaOnly = deltaOnlyOf(presentation);
  const deltaPatch = toggleDeltaPatch(presentation);
  const externalKinds =
    mode === "chart" && !canMultiMeasure && capabilities.kinds.length > 1 && activePlot
      ? capabilities.kinds
      : [];
  const entries: MenuEntry[] = [
    ...(modes.length > 1 ? modes : []).map((option) => {
      const { label, icon: Icon } = viewOption(option, visual);
      return {
        key: option,
        label,
        icon: <Icon />,
        checked: option === mode,
        onSelect: () => stage.switchMode(option),
      };
    }),
    ...externalKinds.flatMap((kind) => {
      const patch = switchKindPatch(presentation, kind);
      if (!patch) return [];
      const Icon = KIND_ICON[kind];
      return [
        {
          key: `kind:${kind}`,
          label: PLOT_KIND_LABEL[kind],
          icon: <Icon />,
          checked: activePlot?.kind === kind,
          onSelect: () => choose(patch),
        },
      ];
    }),
    ...(deltaOnly === undefined || !deltaPatch
      ? []
      : [
          {
            key: "delta",
            label: deltaLabel(deltaOnly),
            icon: <Diff />,
            onSelect: () => choose(deltaPatch),
          },
        ]),
    ...(onCopy ? [{ key: "copy", label: "复制表格", icon: <Copy />, onSelect: onCopy }] : []),
  ];
  const { icon: Current } = viewOption(mode, visual);
  const folds = entries.length > 1;
  return (
    <>
      <div className={`flex items-center ${folds ? "pointer-coarse:hidden" : ""}`}>
        <StageSwitches stage={stage} compact />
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
  highlighted: controlledHighlight,
  onDrillGroup: providedDrillGroup,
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
  /** Optional source row/cell to softly highlight on the active chart or matrix. */
  highlighted?: ChartRecordPoint | null;
  onDrillGroup?: (drill: OrgDrill, value: DrillValue | null) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const { presentation, choices, choose } = stage;
  const { modes, mode, shown, compiled, matrix, capabilities, activePlot } = presentation;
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
  const onDrill = payload.can_drilldown && !busy ? host.drilldown : undefined;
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
  const plottableColumns = useMemo(() => {
    const byKey = new Map(payload.columns.map((c) => [c.key, c]));
    return capabilities.plottable_measures
      .flatMap((m) => {
        const col = byKey.get(m.key);
        return col ? [col] : [];
      })
      .toSorted(
        (a, b) =>
          Number(b.key === payload.primary_measure) - Number(a.key === payload.primary_measure),
      );
  }, [payload.columns, payload.primary_measure, capabilities.plottable_measures]);
  const measureOptions = plottableColumns.length > 1 ? plottableColumns : [];
  const activeMeasureKey =
    compiled?.activeMeasureKey ??
    matrix?.activeMeasure.key ??
    (activePlot?.kind === "matrix" || activePlot?.kind === "rank"
      ? activePlot.measure
      : activePlot?.kind === "series" && activePlot.layers.length === 1
        ? activePlot.layers[0]!.measure
        : undefined);
  const measure = payload.columns.find((c) => c.key === activeMeasureKey);
  const unit = measure && !isPercent(measure) && unitLabel(measure);
  const floor = compact ? "min-h-0" : FULLSCREEN_FLOOR[shown];
  const frame = `transition-opacity ${busy ? "opacity-60" : ""} ${fill ? `flex flex-1 flex-col ${floor}` : ""}`;

  const dims = semanticDimensions(payload.columns, payload.rows);
  const multiClock = isMultiClockStructure(payload);
  const compared = Boolean(payload.comparison?.comparable);
  const singleMeasureOnly = compared || (multiClock && dims.length === 1);
  const canMultiMeasure = stage.canMultiMeasure;
  const canPlotFromTable =
    !compact &&
    shown === "table" &&
    capabilities.kinds.length > 0 &&
    capabilities.plottable_measures.length > 1 &&
    payload.rows.length >= 2;
  const explicitLayers =
    presentation.retainedPlot?.kind === "series" ? presentation.retainedPlot.layers : undefined;

  function toggleLayerMark(measureKey: string, nextMark: SeriesMark) {
    if (activePlot?.kind !== "series") return;
    const nextLayers = activePlot.layers.map((layer) => {
      if (layer.measure === measureKey) return { measure: layer.measure, mark: nextMark };
      const explicit = explicitLayers?.find((e) => e.measure === layer.measure)?.mark;
      return explicit ? { measure: layer.measure, mark: explicit } : { measure: layer.measure };
    });
    choose({ mode: "chart", plot: { kind: "series", layers: nextLayers } });
  }

  function plotSelectedColumns() {
    if (selectedColumns.length === 0) return;
    let plot: PlotSpec;
    if (selectedColumns.length > 1) {
      plot = { kind: "series", layers: selectedColumns.map((key) => ({ measure: key })) };
    } else {
      const key = selectedColumns[0]!;
      const paired = Boolean(
        compared && payload.comparison?.measure_pairs.some((p) => p.current.key === key),
      );
      if (multiClock) {
        plot = { kind: "series", layers: [{ measure: key }] };
      } else if (capabilities.kinds.includes("matrix")) {
        plot = { kind: "matrix", measure: key };
      } else if (capabilities.kinds.includes("rank")) {
        if (paired && payload.rows.length <= MAX_GROUPED_BAR_CATEGORIES) {
          plot = { kind: "series", layers: [{ measure: key, mark: "bar" }] };
        } else if (paired) {
          plot = { kind: "rank", measure: key, value: "delta" };
        } else if (capabilities.line_allowed) {
          plot = { kind: "series", layers: [{ measure: key }] };
        } else {
          plot = { kind: "rank", measure: key };
        }
      } else {
        plot = { kind: "series", layers: [{ measure: key }] };
      }
    }
    setSelectedColumns([]);
    choose({ mode: "chart", plot });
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

  const seriesPicker = drawing && compiled?.allSeriesOptions && compiled.selectedSeriesKeys && (
    <SeriesPicker
      allSeries={compiled.allSeriesOptions}
      selectedSeries={compiled.selectedSeriesKeys}
      onChange={(selectedSeries) => choose({ selectedSeries })}
    />
  );
  const picker =
    drawing &&
    (canMultiMeasure && activePlot ? (
      <>
        <PlotEditor
          options={measureOptions}
          activePlot={activePlot}
          explicitLayers={explicitLayers}
          capabilities={capabilities}
          together={Boolean(compiled?.together)}
          onChange={choose}
        />
        {measure && <MeasureInfo payload={payload} column={measure} host={host} />}
      </>
    ) : measureOptions.length > 1 ? (
      <>
        <MeasurePicker
          options={compiled?.together ? [ALL_MEASURES, ...measureOptions] : measureOptions}
          active={measure ?? ALL_MEASURES}
          onChange={(key) => choose(pickMeasurePatch(payload, presentation, key))}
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
  const soleSeriesLayer =
    !compact &&
    drawing &&
    activePlot?.kind === "series" &&
    activePlot.layers.length === 1 &&
    capabilities.line_allowed
      ? activePlot.layers[0]!
      : undefined;
  const inlineMarkSwitch = soleSeriesLayer && (
    <MarkSwitch
      mark={soleSeriesLayer.mark}
      onChange={(next) => toggleLayerMark(soleSeriesLayer.measure, next)}
    />
  );
  const search = shown === "table" && table.search && (
    <SearchField
      label="筛选表内数据"
      placeholder="筛选表内数据"
      value={table.search.value}
      onChange={table.search.onChange}
      className="h-7 w-44 min-w-0 rounded-md border border-trans-10 bg-transparent px-2 text-primary text-xs placeholder:text-tertiary pa-focus"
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
        <button type="button" onClick={() => stage.switchMode("chart")} className={quietButton}>
          在图中定位
        </button>
      )}
      <button type="button" onClick={() => setHighlight(null)} className={quietButton}>
        清除定位
      </button>
    </div>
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
    (modes.length > 1 ||
      deltaOnlyOf(presentation) !== undefined ||
      (drawing &&
        !canMultiMeasure &&
        capabilities.kinds.length > 1 &&
        activePlot !== undefined)) && <StageSwitches stage={stage} />;
  const onLocateInTable = modes.includes("table")
    ? (point: ChartRecordPoint) => {
        setHighlight(point);
        stage.switchMode("table");
      }
    : undefined;
  const onLocateInChart = modes.includes("chart")
    ? (point: ChartRecordPoint) => {
        setHighlight(point);
        stage.switchMode("chart");
      }
    : undefined;
  const undrawableNotice =
    drawing && shown === "table"
      ? (presentation.notice ??
        (compiled?.undrawable ? UNDRAWABLE[compiled.undrawable] : undefined))
      : undefined;
  const categoryWindowBar = drawing && compiled?.totalCategories !== undefined && (
    <p
      className="flex shrink-0 items-center gap-1.5 pt-1.5 text-2xs text-secondary"
      data-slot="category-window"
    >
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
  );
  const hasStageRow = Boolean(
    picker || inlineMarkSwitch || strayPicker || search || tablePlotBar || highlightBar || switches,
  );
  return (
    <div ref={stageRef} className={`relative ${frame} ${fill ? "" : "space-y-3"}`}>
      {compact && tools && createPortal(lent, tools)}
      {compact && tools === undefined && (
        <div className="pointer-events-none absolute top-0 right-0 z-20 flex items-center rounded-md bg-surface-primary opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/card:pointer-events-auto group-hover/card:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
          {lent}
        </div>
      )}
      {hasStageRow && (
        <div
          className={`flex min-h-7 shrink-0 flex-wrap items-center gap-2 ${fill ? "mb-2" : ""}`}
          data-slot="stage-row"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {picker &&
              measure &&
              payload.columns.filter((c) => c.role === "measure").length > 1 && (
                <span className="mr-0.5 shrink-0 text-2xs text-secondary">
                  {shown === "table" ? "所选指标" : compiled ? "仅绘制" : "仅展示"}
                </span>
              )}
            {picker || search}
          </div>
          {inlineMarkSwitch}
          {tablePlotBar}
          {highlightBar}
          {strayPicker}
          {switches}
        </div>
      )}
      {drawing &&
        compiled?.deltaOnly &&
        choices.plot === undefined &&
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
            onToggleMark={
              !compact && capabilities.line_allowed && activePlot?.kind === "series"
                ? toggleLayerMark
                : undefined
            }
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
                    const row = payload.rows[point.row];
                    if (row) onDrill(drillCell(row, payload));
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
          view={table}
          host={host}
          onDrill={onDrill}
          drills={drills}
          onDrillGroup={onDrillGroup}
          selectableColumns={canPlotFromTable ? plottableKeys : undefined}
          selectedColumns={canPlotFromTable ? selectedColumns : undefined}
          singleMeasureOnly={singleMeasureOnly}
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
