import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, MarkPointComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import {
  chartOption,
  focusPatch,
  chartLayout,
  namesFit,
  pinPatch,
  type RenderState,
  type Viewport,
} from "../compiler/chart_render.ts";
import { readoutModel, type ReadoutModel } from "../compiler/readout.ts";
import { chartColumn, FLOW_CHART_HEIGHT, TILE_CHART_HEIGHT, type StageHeight } from "../scene.ts";
import { useEscapeLayer, useOutsidePress } from "../theme/dismiss.ts";
import { observeElementSize } from "../theme/element_size.ts";
import { CHART_CHROME } from "../design_tokens.ts";
import { useChartInk, type ChartInk } from "../chart_config.ts";
import { drillUnit, type DrillValue } from "../view_edit.ts";
import { ChartLegend, type MeasureEntryRender } from "./ChartLegend.tsx";
import { RankRows } from "./RankRows.tsx";
import { ReadoutCard } from "./ReadoutCard.tsx";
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

// 隐藏主结果期间没有可绘制区域。保留上次尺寸，恢复时读数从原位置缩放。
function observeChart(element: Element, draw: (viewport: Viewport) => void) {
  return observeElementSize(element, (size) => {
    if (size.width > 0 && size.height > 0) draw(size);
  });
}

// 配合 pinPatch 的 triggerOn: "none"：固定读数时由 showTip 固定轴指针位置
export function applyPin(
  instance: Pick<echarts.ECharts, "dispatchAction"> | null,
  pinned: number | null,
): void {
  if (!instance) return;
  if (pinned === null) instance.dispatchAction({ type: "hideTip" });
  else instance.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: pinned });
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
): (() => void) | undefined {
  if (!instance) return;
  let lastIndex: number | null = null;
  const report = (...args: unknown[]) => {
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

type LabelHoverSource = {
  on: (event: "mouseover" | "mouseout", handler: (params: unknown) => void) => void;
  off?: (event: "mouseover" | "mouseout", handler: (params: unknown) => void) => void;
  isDisposed?: () => boolean;
};

/**
 * Reports a click on a category label that names a drillable hierarchy value. Such a click ends at
 * the label: it does not also reach the chart, where a click pins the readout.
 */
export function watchLabelClicks(
  instance: LabelSource,
  categories: () => readonly ChartCategory[],
  onUnit: (unit: DrillValue) => void,
  onNull?: { canClick: () => boolean; click: () => void },
): void {
  instance.on("click", "xAxis", (params) => {
    const { targetType, dataIndex, event } = params as {
      targetType?: string;
      dataIndex?: number;
      event?: { event?: Pick<Event, "stopPropagation"> };
    };
    const category = targetType === "axisLabel" ? categories()[dataIndex ?? -1] : undefined;
    if (!category) return;
    const unit = drillUnit(category);
    if (unit !== undefined) {
      event?.event?.stopPropagation();
      onUnit(unit);
    } else if (onNull?.canClick() && category.raw === null && !category.suppressed) {
      event?.event?.stopPropagation();
      onNull.click();
    }
  });
}

function resolveLabelTitle(
  category: ChartCategory,
  title: string | ((category: ChartCategory) => string) | undefined,
): string | undefined {
  if (!title) return undefined;
  return typeof title === "function" ? title(category) : `${title}：${category.label}`;
}

/** Tracks hover over clickable category axis labels and reports their dynamic drill title. */
export function watchLabelHover(
  instance: LabelHoverSource,
  read: () => {
    categories: readonly ChartCategory[];
    canClick: boolean;
    canClickNull: boolean;
    title: string | ((category: ChartCategory) => string) | undefined;
  },
  onTitle: (title: string | undefined) => void,
): () => void {
  const onOver = (params: unknown) => {
    const { componentType, targetType, dataIndex } = params as {
      componentType?: string;
      targetType?: string;
      dataIndex?: number;
    };
    if ((componentType !== "xAxis" && componentType !== "yAxis") || targetType !== "axisLabel") {
      onTitle(undefined);
      return;
    }
    const { categories, canClick, canClickNull, title } = read();
    const category = categories[dataIndex ?? -1];
    if (
      !category ||
      !canClick ||
      (drillUnit(category) === undefined &&
        !(canClickNull && category.raw === null && !category.suppressed))
    ) {
      onTitle(undefined);
      return;
    }
    onTitle(resolveLabelTitle(category, title));
  };
  const onOut = (params: unknown) => {
    const { componentType, targetType } = params as {
      componentType?: string;
      targetType?: string;
    };
    if ((componentType === "xAxis" || componentType === "yAxis") && targetType === "axisLabel") {
      onTitle(undefined);
    }
  };
  instance.on("mouseover", onOver);
  instance.on("mouseout", onOut);
  return () => {
    if (!instance.isDisposed?.()) {
      instance.off?.("mouseover", onOver);
      instance.off?.("mouseout", onOut);
    }
  };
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
  ink,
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
  ink: ChartInk;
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
      className={`absolute top-0 left-0 z-10 flex max-h-full max-w-full transition-opacity motion-reduce:transition-none ${
        open ? "opacity-100" : "opacity-0"
      } ${pinned ? "" : "pointer-events-none"}`}
      style={{ transitionDuration: `${READOUT_FADE}ms` }}
    >
      <ReadoutCard
        model={held.model}
        ink={ink}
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
  height?: StageHeight;
  onPointClick?: (point: ChartRecordPoint) => void;
  /** Answers a category label that names a drillable hierarchy unit (or null on an optional tier). */
  onLabelClick?: (value: DrillValue | null) => void;
  canClickNullLabel?: boolean;
  labelClickTitle?: string | ((category: ChartCategory) => string);
  /** Chooses which series are drawn above the chart. */
  seriesPicker?: ReactNode;
  measureEntry?: MeasureEntryRender;
};

export function ViewChartCanvas(props: ViewChartCanvasProps) {
  const ink = useChartInk();
  return (
    <>
      {props.seriesPicker && (
        <div className="flex shrink-0 justify-end pb-2">{props.seriesPicker}</div>
      )}
      {props.chart.layout === "rank" ? (
        <RankRows {...props} ink={ink} />
      ) : props.chart.temporal ? (
        <EChartSurface {...props} ink={ink} />
      ) : (
        <CategoryCanvas {...props} ink={ink} />
      )}
    </>
  );
}

/** Categories side by side while each has room for its name; single-axis bar charts fold to rows otherwise, while lines/dual-axis/points scroll horizontally to stay faithful. */
function CategoryCanvas(props: ViewChartCanvasProps & { ink: ChartInk }) {
  const { chart, ink } = props;
  const canFoldToRank = chart.axes.length === 1 && chart.series.every((s) => s.mark === "bar");
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [focused, setFocused] = useState<number | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (frame.current) return observeChart(frame.current, (size) => setWidth(size.width));
  }, []);
  const fits = namesFit(chart, width);
  const flex = chartColumn(props.height);
  if (!canFoldToRank) {
    const scrollWidth =
      width > 0 && !fits ? Math.max(width, chart.categories.length * 64 + 80) : undefined;
    return (
      <div ref={frame} className={`${flex} w-full ${scrollWidth ? "overflow-x-auto" : ""}`}>
        {scrollWidth ? (
          <div className={flex} style={{ minWidth: scrollWidth }}>
            <EChartSurface {...props} />
          </div>
        ) : (
          <EChartSurface {...props} />
        )}
      </div>
    );
  }
  return (
    <div ref={frame} className={`${flex} w-full`}>
      {fits ? (
        <EChartSurface {...props} />
      ) : (
        <>
          <ChartLegend
            chart={chart}
            ink={ink}
            focused={focused}
            onFocus={setFocused}
            measureEntry={props.measureEntry}
          />
          <RankRows {...props} chart={chart} focused={focused} />
        </>
      )}
    </div>
  );
}

function useChartCanvas() {
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<echarts.ECharts | null>(null);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  useIsomorphicLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const created = echarts.init(el, null, { renderer: "svg" });
    instance.current = created;
    const unwatch = observeChart(el, (next) => {
      created.resize();
      setViewport(next);
    });
    return () => {
      unwatch();
      instance.current = null;
      created.dispose();
    };
  }, []);
  return { container, instance, viewport };
}

const SAMPLE: ChartModel = {
  form: "line",
  layout: "cartesian",
  temporal: true,
  categories: ["1月", "2月", "3月", "4月", "5月"].map((label) => ({
    label,
    key: label,
    raw: label,
  })),
  axes: [{ title: "人数" }],
  series: [{ name: "人数", axis: 0, mark: "line", values: [24, 58, 42, 76, 86] }],
  latest: { index: 4, label: "5月" },
};

function useTimeline(chart: ChartModel, viewport: Viewport | null, ink: ChartInk) {
  return useMemo(() => {
    if (!chart.temporal || !viewport || !chart.categories.length) return;
    const { grid, plot, tracks, direct, time } = chartLayout(chart, viewport, ink.labels);
    const band = chart.series.some((s) => s.mark === "bar");
    const step = plot.width / Math.max(1, chart.categories.length - (band ? 0 : 1));
    return {
      grid,
      step,
      width: band ? Math.max(1, step * 0.86) : 1,
      start: grid.left + (band ? step / 2 : 0),
      split: tracks !== undefined,
      periods: direct
        ? time?.labels.map((name, i) => ({ name, key: chart.categories[i]!.key }))
        : undefined,
    };
  }, [chart, viewport, ink.labels]);
}

// One cursor for the plot and the readout. Moving it never rebuilds the chart.
function PeriodLabels({
  timeline,
  selected,
  ink,
}: {
  timeline: ReturnType<typeof useTimeline>;
  selected: number;
  ink: ChartInk;
}) {
  if (!timeline?.periods) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 text-center text-xs leading-4"
      style={{ bottom: timeline.grid.bottom - 7 }}
    >
      {timeline.periods.map(({ name, key }, i) => {
        const [period, year] = name.split("\n");
        const active = selected === i;
        return (
          <span
            key={key}
            className="absolute flex -translate-x-1/2 flex-col items-center whitespace-nowrap"
            style={{
              left: timeline.start + i * timeline.step,
              color: ink.tone(CHART_CHROME.axisText),
            }}
          >
            <span
              data-current={active || undefined}
              className="rounded-full px-1.5 py-px"
              style={
                active
                  ? { background: ink.accent, color: ink.tone(CHART_CHROME.surface) }
                  : undefined
              }
            >
              {period}
            </span>
            {year && <span className="text-[11px]">{year}</span>}
          </span>
        );
      })}
    </div>
  );
}

/** A static example, using the very same layout and series as a report. */
export function ChartStyleSample({ ink }: { ink: ChartInk }) {
  const { container, instance, viewport } = useChartCanvas();
  useIsomorphicLayoutEffect(() => {
    if (!viewport || !instance.current) return;
    const option = chartOption(SAMPLE, { ink, viewport, reducedMotion: true });
    instance.current.setOption({ ...option, tooltip: { show: false } }, { notMerge: true });
    if (ink.line.points === "cursor")
      instance.current.dispatchAction({ type: "highlight", dataIndex: SAMPLE.latest!.index });
  }, [instance, viewport, ink]);
  const timeline = useTimeline(SAMPLE, viewport, ink);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none relative h-32 w-full rounded-lg"
      style={{ background: ink.tone(CHART_CHROME.surface) }}
    >
      <div className="absolute inset-0" ref={container} />
      <PeriodLabels timeline={timeline} selected={SAMPLE.latest!.index} ink={ink} />
    </div>
  );
}

function EChartSurface({
  chart,
  onPointClick,
  onLabelClick,
  canClickNullLabel = false,
  labelClickTitle,
  ink,
  height,
  measureEntry,
}: ViewChartCanvasProps & { ink: ChartInk }) {
  const block = useRef<HTMLDivElement>(null);
  const { container, instance, viewport } = useChartCanvas();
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

  const [prevChart, setPrevChart] = useState(chart);
  if (prevChart !== chart) {
    setPrevChart(chart);
    setLegendFocus(null);
    setCardFocus(null);
    setIndex(null);
    setPinnedState(null);
  }

  const setPinned = (next: Readout | null) => {
    setCardFocus(null);
    setPinnedState(next);
  };
  const hover: Readout | null = index === null ? null : { index };
  const readout = pinned ?? hover;
  const focused = legendFocus ?? (pinned ? cardFocus : null);
  useOutsidePress(pinned !== null, block, () => setPinned(null));
  useEscapeLayer("readout", pinned !== null, block, () => setPinned(null));

  const labels = useRef({
    categories: chart.categories,
    onLabelClick,
    canClickNullLabel,
    labelClickTitle,
  });
  labels.current = {
    categories: chart.categories,
    onLabelClick,
    canClickNullLabel,
    labelClickTitle,
  };
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const created = instance.current;
    if (!created) return;
    watchLabelClicks(
      created as LabelSource,
      () => labels.current.categories,
      (unit) => labels.current.onLabelClick?.(unit),
      {
        canClick: () => Boolean(labels.current.canClickNullLabel && labels.current.onLabelClick),
        click: () => labels.current.onLabelClick?.(null),
      },
    );
    const releaseLabelHover = watchLabelHover(
      created as LabelHoverSource,
      () => ({
        categories: labels.current.categories,
        canClick: labels.current.onLabelClick !== undefined,
        canClickNull: labels.current.canClickNullLabel,
        title: labels.current.labelClickTitle,
      }),
      (next) => {
        if (next) el.title = next;
        else el.removeAttribute("title");
      },
    );
    return () => {
      releaseLabelHover();
      el.removeAttribute("title");
    };
  }, [container, instance]);

  const pinnedIndex = pinned?.index ?? null;
  const timeline = useTimeline(chart, viewport, ink);
  const selected = index ?? chart.latest?.index ?? chart.categories.length - 1;
  const periodIndex = chart.temporal ? (ink.line.points === "cursor" ? selected : index) : null;
  // ECharts 重建后需要恢复系列焦点、固定读数与时间图当前时点。
  const overlay = useRef({ focused, pinnedIndex, periodIndex });
  overlay.current = { focused, pinnedIndex, periodIndex };
  const appliedFocus = useRef<number | null>(null);
  const appliedPin = useRef<number | null>(null);
  const appliedPeriod = useRef<number | null>(null);
  const labelAction = onLabelClick !== undefined;
  type EChartOption = Parameters<echarts.ECharts["setOption"]>[0];
  useEffect(() => {
    const current = instance.current;
    if (!current || !viewport) return;
    container.current?.removeAttribute("title");
    const state: RenderState = {
      ink,
      viewport,
      labelAction,
      reducedMotion:
        typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
    const option = chartOption(chart, state);
    if (chart.temporal) option.tooltip = { show: false, triggerOn: "none" };
    current.setOption(option as EChartOption, { notMerge: true });
    const active = overlay.current;
    if (active.focused !== null)
      current.setOption(focusPatch(chart, active.focused, state) as EChartOption);
    appliedFocus.current = active.focused;
    if (active.pinnedIndex !== null) {
      current.setOption(pinPatch(true) as EChartOption);
      applyPin(current, active.pinnedIndex);
    }
    if (active.periodIndex !== null) {
      current.dispatchAction({ type: "highlight", dataIndex: active.periodIndex });
    }
    appliedPeriod.current = active.periodIndex;
  }, [chart, ink, viewport, labelAction, instance, container]);
  useEffect(() => {
    if (!viewport || appliedFocus.current === focused) return;
    instance.current?.setOption(focusPatch(chart, focused, { ink, viewport }) as EChartOption);
    // ECharts 更新系列时会回收临时高亮点，重新点亮同一期。
    if (chart.temporal && appliedPeriod.current !== null)
      instance.current?.dispatchAction({ type: "highlight", dataIndex: appliedPeriod.current });
    appliedFocus.current = focused;
  }, [chart, ink, viewport, focused, instance]);
  useEffect(() => {
    const current = instance.current;
    if (!current || appliedPin.current === pinnedIndex) return;
    current.setOption(pinPatch(pinnedIndex !== null) as EChartOption);
    applyPin(current, pinnedIndex);
    appliedPin.current = pinnedIndex;
  }, [pinnedIndex, instance]);

  useEffect(
    () => (chart.temporal ? undefined : subscribeReadout(instance.current, setIndex)),
    [chart.temporal, instance],
  );

  useEffect(() => {
    const current = instance.current;
    if (!current || !viewport || appliedPeriod.current === periodIndex) return;
    if (appliedPeriod.current !== null) {
      current.dispatchAction({ type: "downplay", dataIndex: appliedPeriod.current });
    }
    if (periodIndex !== null) {
      current.dispatchAction({ type: "highlight", dataIndex: periodIndex });
    }
    appliedPeriod.current = periodIndex;
  }, [viewport, periodIndex, instance]);

  useEffect(() => {
    const el = block.current;
    if (!el) return;
    let previous: Viewport | null = null;
    return observeChart(el, (next) => {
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

  const selectAt = (event: { clientX: number; currentTarget: HTMLDivElement }) => {
    if (!timeline?.step) return;
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    setIndex(
      Math.max(
        0,
        Math.min(chart.categories.length - 1, Math.round((x - timeline.start) / timeline.step)),
      ),
    );
  };
  const legend = (
    <ChartLegend
      chart={chart}
      ink={ink}
      focused={focused}
      onFocus={setLegendFocus}
      measureEntry={measureEntry}
      reading={
        chart.temporal && selected >= 0
          ? { index: selected, select: setIndex, open: onPointClick }
          : undefined
      }
    />
  );
  return (
    <div ref={block} className={`relative w-full ${chartColumn(height)}`}>
      {!chart.temporal && legend}
      <div
        data-slot="chart-canvas"
        data-tracks={timeline?.split ? 2 : 1}
        className={height ? "relative isolate min-h-28 w-full flex-1" : "relative isolate w-full"}
        style={
          height
            ? {
                flexBasis: height === "bounded" ? 0 : TILE_CHART_HEIGHT,
                ...(timeline?.split && { minHeight: 210 }),
              }
            : { height: FLOW_CHART_HEIGHT }
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 这一层是 echarts 画布，不是控件；加上控件语义会让读屏器报出一个无法操作的元素 */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: 悬停和固定读数是鼠标的增强功能；键盘用户通过表格或导出读取同一份结果 */}
        <div
          className={`absolute inset-0 ${chart.temporal ? "touch-pan-y cursor-crosshair" : onPointClick ? "cursor-pointer" : ""}`}
          onPointerDown={chart.temporal ? selectAt : undefined}
          onPointerMove={chart.temporal ? selectAt : undefined}
          onClick={chart.temporal ? selectAt : () => setPinned(pinned ? null : hover)}
          onMouseLeave={() => {
            if (!chart.temporal) setIndex(null);
            container.current?.removeAttribute("title");
          }}
          onMouseMove={chart.temporal ? undefined : trackPointer}
          ref={container}
        />
        <PeriodLabels timeline={timeline} selected={selected} ink={ink} />
        {timeline && !timeline.periods && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -z-1 rounded-sm bg-trans-5"
            style={{
              top: timeline.grid.top,
              bottom: timeline.grid.bottom,
              left: timeline.start + selected * timeline.step - timeline.width / 2,
              width: timeline.width,
              ...(timeline.width === 1 && { background: "var(--trans-25)" }),
            }}
          />
        )}
      </div>
      {chart.temporal ? (
        legend
      ) : (
        <ReadoutLayer
          card={card}
          pointer={pointer}
          chart={chart}
          ink={ink}
          readout={readout}
          pinned={pinned !== null}
          bounds={bounds}
          onClose={() => setPinned(null)}
          onFocus={setCardFocus}
          onOpenPoint={onPointClick}
        />
      )}
    </div>
  );
}
