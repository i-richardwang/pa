import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, LockKeyhole } from "lucide-react";
import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, MarkPointComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { CardHighlightCell } from "../card_host.ts";
import { chartMarkerClass, focusedColor, legendRowClass, themedColor } from "../chart_config.ts";
import {
  chartOption,
  focusPatch,
  inFocus,
  pinPatch,
  plotRect,
  referenceFill,
  type RenderState,
  type Viewport,
} from "../compiler/chart_render.ts";
import { formatMeasureValue } from "../compiler/format.ts";
import { readoutModel, type ReadoutModel } from "../compiler/readout.ts";
import { CHART_CHROME } from "../design_tokens.ts";
import { FLOW_CHART_HEIGHT, scrollPane, type ViewScene } from "../scene.ts";
import { useEscapeLayer, useOutsidePress } from "../theme/dismiss.ts";
import { observeElementSize } from "../theme/element_size.ts";
import { useDarkTheme } from "../theme/use_dark_theme.ts";
import { drillUnit } from "../view_edit.ts";
import { PlotSlab } from "./PlotSlab.tsx";
import { RankRows } from "./RankRows.tsx";
import { ReadoutCard } from "./ReadoutCard.tsx";
import { SUPPRESSED_TITLE } from "./ValueCell.tsx";
import type { ChartCategory, ChartModel, ChartRecordPoint } from "./ViewModels.ts";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  MarkPointComponent,
  TooltipComponent,
  SVGRenderer,
]);

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// 配合 pinPatch 的 triggerOn: "none"：固定读数时由 showTip 固定轴指针位置
export function applyPin(
  instance: Pick<echarts.ECharts, "dispatchAction"> | null,
  pinned: number | null,
  seriesIndex = 0,
): void {
  if (!instance) return;
  if (pinned === null) instance.dispatchAction({ type: "hideTip" });
  else instance.dispatchAction({ type: "showTip", seriesIndex, dataIndex: pinned });
}

/** A drawn point, by its series and its category. */
type Mark = { series: number; index: number };

/** Where a chart draws a figure of its card; charts draw no overall row. */
function markOf({ records }: ChartModel, cell: CardHighlightCell | undefined): Mark | undefined {
  if (cell?.row_index === undefined) return undefined;
  for (const [series, points] of (records?.points ?? []).entries()) {
    const index = points.findIndex(
      (point) => point?.row === cell.row_index && point?.column === cell.col_key,
    );
    if (index >= 0) return { series, index };
  }
  return undefined;
}

const READOUT_OFFSET = 24;
const READOUT_EDGE = 10;
const READOUT_FADE = 150;

export function readoutPosition(
  pointer: { x: number; y: number },
  card: { width: number; height: number },
  bounds: { width: number; height: number },
): { left: number; top: number } {
  const clamp = (value: number, room: number) =>
    Math.max(READOUT_EDGE, Math.min(value, Math.max(READOUT_EDGE, room - READOUT_EDGE)));
  const leftSide = pointer.x - READOUT_OFFSET - card.width;
  const left = leftSide >= READOUT_EDGE ? leftSide : pointer.x + READOUT_OFFSET;
  return {
    left: clamp(left, bounds.width - card.width),
    top: clamp(pointer.y - card.height / 2, bounds.height - card.height),
  };
}

type Readout = { index: number };
type Pointer = { x: number; y: number };

/** The same place in a chart that has been resized. */
export function movedPointer(pointer: Pointer, from: Viewport, to: Viewport): Pointer {
  if (from.width <= 0 || from.height <= 0) return pointer;
  return {
    x: (pointer.x * to.width) / from.width,
    y: (pointer.y * to.height) / from.height,
  };
}

function positionReadout(node: HTMLDivElement | null, pointer: Pointer, bounds: Viewport) {
  if (!node) return;
  const { left, top } = readoutPosition(
    pointer,
    { width: node.offsetWidth, height: node.offsetHeight },
    bounds,
  );
  node.style.transform = `translate3d(${left}px,${top}px,0)`;
}

type ReadoutSource = {
  on: (event: string, handler: (...args: unknown[]) => void) => void;
  off: (event: string, handler: (...args: unknown[]) => void) => void;
  isDisposed?: () => boolean;
  getZr: () => {
    on: (event: string, handler: () => void) => void;
    off: (event: string, handler: () => void) => void;
  };
};

export function subscribeReadout(
  instance: ReadoutSource | null,
  onIndex: (index: number | null) => void,
  /** Whether the pointer is being moved by the card rather than by its reader. */
  ignored: () => boolean = () => false,
): (() => void) | undefined {
  if (!instance) return;
  let lastIndex: number | null = null;
  const report = (...args: unknown[]) => {
    if (ignored()) return;
    const params = args[0] as
      | { dataIndex?: number; axesInfo?: { axisDim: string; value: number }[] }
      | undefined;
    // 整列缺失或受保护时没有系列数据点，仍可通过分类轴读取该列。
    const position =
      params?.axesInfo?.find((axis) => axis.axisDim === "x")?.value ?? params?.dataIndex;
    const index =
      typeof position === "number" && Number.isInteger(position) && position >= 0 ? position : null;
    if (lastIndex === index) return;
    lastIndex = index;
    onIndex(index);
  };
  const leave = () => report();
  // 须缓存 zr 引用用于清理：前置 effect 先执行 dispose()，卸载时再调 getZr() 会失效
  const zr = instance.getZr();
  instance.on("updateAxisPointer", report);
  zr.on("globalout", leave);
  return () => {
    if (!instance.isDisposed?.()) {
      instance.off("updateAxisPointer", report);
    }
    zr.off("globalout", leave);
  };
}

type LabelSource = {
  on: (event: "click", query: string, handler: (params: unknown) => void) => void;
};

/**
 * Reports a click on a category label that names an organization unit. Such a click ends at the
 * label: it does not also reach the chart, where a click pins the readout.
 */
export function watchLabelClicks(
  instance: LabelSource,
  categories: () => readonly ChartCategory[],
  onUnit: (unit: string) => void,
): void {
  instance.on("click", "xAxis", (params) => {
    const { targetType, dataIndex, event } = params as {
      targetType?: string;
      dataIndex?: number;
      event?: { event?: Pick<Event, "stopPropagation"> };
    };
    const category = targetType === "axisLabel" ? categories()[dataIndex ?? -1] : undefined;
    const unit = category && drillUnit(category);
    if (!unit) return;
    event?.event?.stopPropagation();
    onUnit(unit);
  });
}

const COLLAPSED_LEGEND_ITEMS = 8;

/**
 * One entry per current series. Comparison references are not listed one by one: a single neutral
 * key names what the dashed lines or outlined bars stand for, whichever series they belong to, and
 * a series lights up with its reference.
 */
function LegendRow({
  chart,
  dark,
  scene,
  focused,
  expanded,
  onFocus,
  onToggleExpanded,
}: {
  chart: ChartModel;
  dark: boolean;
  scene: ViewScene;
  focused: number | null;
  expanded: boolean;
  onFocus: (index: number | null) => void;
  onToggleExpanded: () => void;
}) {
  const { latest, comparison } = chart;
  const items = chart.series.flatMap((item, index) =>
    item.pair === undefined ? [{ item, index }] : [],
  );
  const reference = chart.series.find((item) => item.pair !== undefined);
  const neutral = themedColor(CHART_CHROME.reference.light, dark);
  if (items.length < 2 && !reference) return null;
  const latestOf = (index: number) =>
    latest ? chart.series[index]?.values[latest.index] : undefined;

  const crowded = items.length > COLLAPSED_LEGEND_ITEMS;
  const visibleItems = !crowded || expanded ? items : items.slice(0, COLLAPSED_LEGEND_ITEMS);
  const hiddenCount = items.length - visibleItems.length;

  return (
    <div
      className={`${legendRowClass(scene, latest !== undefined)}${
        crowded && expanded ? " max-h-32 overflow-y-auto" : ""
      }`}
      data-slot="chart-legend"
    >
      {latest && (
        <p className="hidden text-secondary text-xs pointer-coarse:col-span-2 pointer-coarse:block">
          {latest.label}
        </p>
      )}
      {reference && comparison && (
        <span
          className="grid min-w-0 grid-cols-[7px_1fr] gap-x-1.5 text-secondary text-xs pointer-coarse:gap-x-2.5 pointer-coarse:text-sm"
          data-legend="reference"
        >
          <span
            aria-hidden="true"
            className={`${chartMarkerClass()} ${reference.mark === "bar" ? "rounded-xs border" : "rounded-none [mask-image:repeating-linear-gradient(90deg,black_0_3px,transparent_3px_5px)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:100%_2px]"}`}
            style={
              reference.mark === "bar"
                ? { backgroundColor: referenceFill(neutral), borderColor: neutral }
                : { backgroundColor: neutral }
            }
          />
          <span className="truncate">对照 · {comparison.reference}</span>
        </span>
      )}
      {visibleItems.map(({ item, index: i }) => (
        <button
          className="group grid min-w-0 cursor-pointer grid-cols-[7px_1fr] grid-rows-1 gap-x-1.5 gap-y-0.5 rounded-sm border-0 bg-transparent p-0 text-left text-xs tabular-nums pa-focus pointer-coarse:gap-x-2.5 pointer-coarse:text-sm"
          key={i}
          onBlur={() => onFocus(null)}
          onFocus={() => onFocus(i)}
          onMouseEnter={() => onFocus(i)}
          onMouseLeave={() => onFocus(null)}
          type="button"
        >
          <span
            aria-hidden="true"
            className={`${chartMarkerClass()} row-span-2 ${item.mark === "bar" ? "rounded-xs" : ""}`}
            style={{
              backgroundColor: themedColor(
                focusedColor(item.color, inFocus(chart, i, focused)),
                dark,
              ),
            }}
          />
          <span
            className={`truncate group-hover:text-primary ${
              focused === i ? "text-primary" : "text-secondary"
            }`}
          >
            {items.length === 1 && comparison ? comparison.current : item.name}
          </span>
          {latestOf(i) != null && (
            <span className="col-start-2 hidden truncate font-book text-base text-primary pointer-coarse:block">
              {formatMeasureValue(latestOf(i) as number, item)}
            </span>
          )}
        </button>
      ))}
      {crowded && (
        <button
          aria-expanded={expanded}
          className="inline-flex cursor-pointer items-center gap-0.5 rounded-sm border-0 bg-transparent px-1 text-gray-stronger text-xs hover:bg-trans-5 pa-focus"
          onClick={onToggleExpanded}
          type="button"
        >
          {expanded ? (
            <>
              收起图例
              <ChevronUp aria-hidden="true" className="size-3" />
            </>
          ) : (
            <>
              其余 {hiddenCount} 项<ChevronDown aria-hidden="true" className="size-3" />
            </>
          )}
        </button>
      )}
    </div>
  );
}

// 仅按 present 布尔值驱动进出动画，最新值存入 ref 避免对象引用变化反复触发 effect
function useFloatingPresence<T>(
  value: T | null,
  duration: number,
): { held: T | null; open: boolean } {
  const present = value !== null;
  const last = useRef<T | null>(value);
  if (value !== null) last.current = value;
  const [lingering, setLingering] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (present) {
      setLingering(true);
      if (typeof requestAnimationFrame === "function") {
        const frame = requestAnimationFrame(() => setOpen(true));
        return () => cancelAnimationFrame(frame);
      }
      setOpen(true);
      return;
    }
    setOpen(false);
    const timer = setTimeout(() => setLingering(false), duration);
    return () => clearTimeout(timer);
  }, [present, duration]);
  return { held: present || lingering ? last.current : null, open };
}

function ReadoutLayer({
  chart,
  dark,
  readout,
  pinned,
  bounds,
  card,
  pointer,
  onClose,
  onFocus,
  onOpenPoint,
}: {
  chart: ChartModel;
  dark: boolean;
  readout: Readout | null;
  card: React.RefObject<HTMLDivElement | null>;
  pointer: React.RefObject<Pointer>;
  pinned: boolean;
  bounds: { width: number; height: number };
  onClose: () => void;
  onFocus: (series: number | null) => void;
  onOpenPoint?: (point: ChartRecordPoint) => void;
}) {
  const model: ReadoutModel | null = readout ? readoutModel(chart, readout.index) : null;
  const { held, open } = useFloatingPresence(
    model && readout ? { model, readout } : null,
    READOUT_FADE,
  );

  useIsomorphicLayoutEffect(() => {
    positionReadout(card.current, pointer.current, bounds);
  });
  if (!held) return null;
  return (
    <div
      ref={card}
      data-readout={pinned ? "pinned" : "hover"}
      className={`absolute top-0 left-0 z-10 max-h-full max-w-full overflow-auto transition-opacity motion-reduce:transition-none ${
        open ? "opacity-100" : "opacity-0"
      } ${pinned ? "" : "pointer-events-none"}`}
      style={{ transitionDuration: `${READOUT_FADE}ms` }}
    >
      <ReadoutCard
        model={held.model}
        dark={dark}
        pinned={pinned}
        onClose={onClose}
        onRowHover={onFocus}
        onRowClick={onOpenPoint}
      />
    </div>
  );
}

type ViewChartCanvasProps = {
  chart: ChartModel;
  scene: ViewScene;
  /** The container sets the height: the chart takes all of it instead of its own. */
  fill?: boolean;
  onPointClick?: (point: ChartRecordPoint) => void;
  /** Answers a category label that names an organization unit. */
  onLabelClick?: (value: string) => void;
  labelClickTitle?: string;
  highlightedCell?: CardHighlightCell;
};

export function ViewChartCanvas(props: ViewChartCanvasProps) {
  const dark = useDarkTheme();
  if (props.chart.layout === "rank")
    return (
      <div className={`w-full ${scrollPane(props.fill ?? false)}`}>
        <PlotSlab scene={props.scene} frame="rank">
          <RankRows
            chart={props.chart}
            dark={dark}
            onPointClick={props.onPointClick}
            onLabelClick={props.onLabelClick}
            labelClickTitle={props.labelClickTitle}
            highlightedCell={props.highlightedCell}
          />
        </PlotSlab>
      </div>
    );
  return <EChartSurface {...props} dark={dark} />;
}

function EChartSurface({
  chart,
  scene,
  onPointClick,
  onLabelClick,
  dark,
  fill = false,
  highlightedCell,
}: ViewChartCanvasProps & { dark: boolean }) {
  const block = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<echarts.ECharts | null>(null);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [legendFocus, setLegendFocus] = useState<number | null>(null);
  const [cardFocus, setCardFocus] = useState<number | null>(null);
  const [index, setIndex] = useState<number | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const card = useRef<HTMLDivElement>(null);
  const frame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const [pinned, setPinnedState] = useState<Readout | null>(null);
  const [legendExpanded, setLegendExpanded] = useState(false);

  const [prevChart, setPrevChart] = useState(chart);
  if (prevChart !== chart) {
    setPrevChart(chart);
    setLegendFocus(null);
    setCardFocus(null);
    setIndex(null);
    setPinnedState(null);
    setLegendExpanded(false);
  }

  const setPinned = (next: Readout | null) => {
    setCardFocus(null);
    setPinnedState(next);
  };
  const hover: Readout | null = index === null ? null : { index };
  const readout = pinned ?? hover;
  const mark = useMemo(() => markOf(chart, highlightedCell), [chart, highlightedCell]);
  // What the reader does in the chart goes before what the text around it points at.
  const guide = readout ? undefined : mark;
  const guided = guide && chart.series.length > 1 ? guide.series : null;
  const focused = legendFocus ?? (pinned ? cardFocus : guided);
  useOutsidePress(pinned !== null, block, () => setPinned(null));
  useEscapeLayer("readout", pinned !== null, block, () => setPinned(null));

  const labels = useRef({ categories: chart.categories, onLabelClick });
  labels.current = { categories: chart.categories, onLabelClick };
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    // 须显式指定 renderer: "svg"，echarts.init 默认仍使用 canvas
    const created = echarts.init(el, null, { renderer: "svg" });
    instance.current = created;
    watchLabelClicks(
      created as LabelSource,
      () => labels.current.categories,
      (unit) => labels.current.onLabelClick?.(unit),
    );
    return () => {
      instance.current = null;
      created.dispose();
    };
  }, []);

  const pinnedIndex = pinned?.index ?? null;
  // 整图重建只跟随图形、主题与尺寸；焦点与固定读数各自以补丁叠加，重建后按当前值补上。
  const overlay = useRef({ focused, pinnedIndex, guide, reading: readout !== null });
  overlay.current = { focused, pinnedIndex, guide, reading: readout !== null };
  const appliedFocus = useRef<number | null>(null);
  const appliedPin = useRef<number | null>(null);
  const appliedGuide = useRef<Mark | undefined>(undefined);
  const guiding = useRef(false);
  const pointAt = useCallback((current: echarts.ECharts, at: Mark | undefined) => {
    guiding.current = true;
    if (at) applyPin(current, at.index, at.series);
    // `hideTip` would leave the axis pointer drawn.
    else current.dispatchAction({ type: "updateAxisPointer", currTrigger: "leave" });
    guiding.current = false;
  }, []);
  const labelAction = onLabelClick !== undefined;
  type EChartOption = Parameters<echarts.ECharts["setOption"]>[0];
  useEffect(() => {
    const current = instance.current;
    if (!current || !viewport) return;
    const state: RenderState = {
      dark,
      scene,
      viewport,
      labelAction,
      reducedMotion:
        typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
    current.setOption(chartOption(chart, state) as EChartOption, { notMerge: true });
    const active = overlay.current;
    if (active.focused !== null)
      current.setOption(focusPatch(chart, active.focused, state) as EChartOption);
    appliedFocus.current = active.focused;
    if (active.pinnedIndex !== null) {
      current.setOption(pinPatch(true) as EChartOption);
      applyPin(current, active.pinnedIndex);
    }
    if (active.guide) pointAt(current, active.guide);
  }, [chart, dark, scene, viewport, labelAction, pointAt]);
  useEffect(() => {
    if (!viewport || appliedFocus.current === focused) return;
    instance.current?.setOption(
      focusPatch(chart, focused, { dark, scene, viewport }) as EChartOption,
    );
    appliedFocus.current = focused;
  }, [chart, dark, scene, viewport, focused]);
  useEffect(() => {
    const current = instance.current;
    if (!current || appliedPin.current === pinnedIndex) return;
    current.setOption(pinPatch(pinnedIndex !== null) as EChartOption);
    applyPin(current, pinnedIndex);
    appliedPin.current = pinnedIndex;
  }, [pinnedIndex]);
  useEffect(() => {
    const current = instance.current;
    if (!current || appliedGuide.current === guide) return;
    // Once the reader points at the chart, the pointer is theirs and is not taken away.
    if (guide || !overlay.current.reading) pointAt(current, guide);
    appliedGuide.current = guide;
  }, [guide, pointAt]);

  useEffect(() => subscribeReadout(instance.current, setIndex, () => guiding.current), []);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    return observeElementSize(el, (next) => {
      instance.current?.resize();
      setViewport({ width: next.width, height: next.height });
    });
  }, []);

  useEffect(() => {
    const el = block.current;
    if (!el) return;
    let previous: Viewport | null = null;
    return observeElementSize(el, (next) => {
      // 固定的读数随图表缩放，仍停在它所读的那一列旁。
      if (previous) pointer.current = movedPointer(pointer.current, previous, next);
      previous = next;
      setBounds({ width: next.width, height: next.height });
    });
  }, []);

  const trackPointer = (event: { clientX: number; clientY: number }) => {
    if (pinned) return;
    const rect = block.current?.getBoundingClientRect();
    if (!rect) return;
    pointer.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      positionReadout(card.current, pointer.current, bounds);
    });
  };

  const protectedCells = chart.series.some((item) => item.suppressed?.some(Boolean));
  return (
    <div
      ref={block}
      className={fill ? "relative flex min-h-0 w-full flex-1 flex-col" : "relative w-full"}
    >
      <LegendRow
        chart={chart}
        dark={dark}
        expanded={legendExpanded}
        focused={focused}
        onFocus={setLegendFocus}
        onToggleExpanded={() => setLegendExpanded((open) => !open)}
        scene={scene}
      />
      <div
        data-slot="chart-canvas"
        className={
          fill
            ? `relative w-full flex-1 ${scene === "tile" ? "min-h-28" : "min-h-64"}`
            : "relative w-full"
        }
        style={fill ? undefined : { height: FLOW_CHART_HEIGHT }}
      >
        <PlotSlab scene={scene} rect={plotRect(scene)} frame="plot" />
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 这一层是 echarts 画布，不是控件；加上控件语义会让读屏器报出一个无法操作的元素 */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: 悬停和固定读数是鼠标的增强功能；键盘用户通过表格或导出读取同一份结果 */}
        <div
          className={`absolute inset-0 ${onPointClick ? "cursor-pointer" : ""}`}
          onClick={() => setPinned(pinned ? null : hover)}
          onMouseLeave={() => setIndex(null)}
          onMouseMove={trackPointer}
          ref={container}
        />
      </div>
      {(chart.censored?.length || protectedCells) && (
        <div className="shrink-0 space-y-0.5 px-4 pt-1 text-2xs text-secondary">
          {chart.censored?.length ? (
            <p data-censored="true">
              * {chart.censored.join("、")} 观察窗未满，已排除未满期样本，数值仍会变化
            </p>
          ) : null}
          {protectedCells && (
            <p data-governance="protected" className="flex items-center gap-1">
              <LockKeyhole className="size-3 shrink-0" />
              锁标处{SUPPRESSED_TITLE}
            </p>
          )}
        </div>
      )}
      <ReadoutLayer
        card={card}
        pointer={pointer}
        chart={chart}
        dark={dark}
        readout={readout}
        pinned={pinned !== null}
        bounds={bounds}
        onClose={() => setPinned(null)}
        onFocus={setCardFocus}
        onOpenPoint={onPointClick}
      />
    </div>
  );
}
