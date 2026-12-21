import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, MarkPointComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { chartMarkerClass, focusedColor, legendRowClass, themedColor } from "../chart_config.ts";
import {
  plotRect,
  renderFocusPatch,
  renderOption,
  type Viewport,
} from "../compiler/chart_render.ts";
import { formatMeasureValue } from "../compiler/format.ts";
import { readoutModel, type ReadoutModel } from "../compiler/readout.ts";
import { VIEW_SCENES, type ViewScene } from "../scene.ts";
import { useDismiss } from "../theme/dismiss.ts";
import { observeElementSize } from "../theme/element_size.ts";
import { useDarkTheme } from "../theme/use_dark_theme.ts";
import { PlotSlab } from "./PlotSlab.tsx";
import { RankRows } from "./RankRows.tsx";
import { ReadoutCard } from "./ReadoutCard.tsx";
import type { ChartRecordPoint, ViewChart } from "./ViewModels.ts";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  MarkPointComponent,
  TooltipComponent,
  SVGRenderer,
]);

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// 配合 renderOption 的 triggerOn: "none"：钉住时由 showTip 固定轴指针位置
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

const COLLAPSED_LEGEND_ITEMS = 8;

function LegendRow({
  chart,
  dark,
  scene,
  focused,
  expanded,
  onFocus,
  onToggleExpanded,
}: {
  chart: ViewChart;
  dark: boolean;
  scene: ViewScene;
  focused: number | null;
  expanded: boolean;
  onFocus: (index: number | null) => void;
  onToggleExpanded: () => void;
}) {
  const { legend: items, latest } = chart.model;
  if (items.length < 2) return null;
  const latestOf = (index: number) => (latest ? items[index]?.values[latest.index] : undefined);

  const crowded = items.length > COLLAPSED_LEGEND_ITEMS;
  const seenNames = new Map<string, number>();
  const keyedItems = items.map((item, i) => {
    const count = seenNames.get(item.name) ?? 0;
    seenNames.set(item.name, count + 1);
    return { item, index: i, key: `${count}:${item.name}` };
  });
  const visibleItems =
    !crowded || expanded ? keyedItems : keyedItems.slice(0, COLLAPSED_LEGEND_ITEMS);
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
      {visibleItems.map(({ item, index: i, key }) => (
        <button
          className="group grid min-w-0 cursor-pointer grid-cols-[7px_1fr] grid-rows-1 gap-x-1.5 gap-y-0.5 rounded-sm border-0 bg-transparent p-0 text-left text-xs tabular-nums pa-focus pointer-coarse:gap-x-2.5 pointer-coarse:text-sm"
          key={key}
          onBlur={() => onFocus(null)}
          onFocus={() => onFocus(i)}
          onMouseEnter={() => onFocus(i)}
          onMouseLeave={() => onFocus(null)}
          type="button"
        >
          <span
            aria-hidden="true"
            className={`${chartMarkerClass()} row-span-2 ${item.baseline && chart.form === "line" ? "rounded-none [mask-image:repeating-linear-gradient(90deg,black_0_3px,transparent_3px_5px)]" : ""}`}
            style={{ backgroundColor: themedColor(focusedColor(item.color, i, focused), dark) }}
          />
          <span
            className={`truncate group-hover:text-primary ${
              focused === i ? "text-primary" : "text-secondary"
            }`}
          >
            {item.name}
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
  canOpenPoint,
}: {
  chart: ViewChart;
  dark: boolean;
  readout: Readout | null;
  card: React.RefObject<HTMLDivElement | null>;
  pointer: React.RefObject<Pointer>;
  pinned: boolean;
  bounds: { width: number; height: number };
  onClose: () => void;
  onFocus: (series: number | null) => void;
  onOpenPoint?: (point: ChartRecordPoint) => void;
  canOpenPoint?: (point: ChartRecordPoint) => boolean;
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
        canOpenRow={canOpenPoint}
      />
    </div>
  );
}

type ViewChartCanvasProps = {
  chart: ViewChart;
  scene: ViewScene;
  maxHeight?: number;
  fullscreen?: boolean;
  onPointClick?: (point: ChartRecordPoint) => void;
  canOpenPoint?: (point: ChartRecordPoint) => boolean;
  onLabelClick?: (label: string) => void;
  labelClickTitle?: string;
};

export function ViewChartCanvas(props: ViewChartCanvasProps) {
  const dark = useDarkTheme();

  if (props.chart.layout === "rank") {
    // 排名面板按内容收高，铺满场景下超出可用高度时在面板内滚动。
    return (
      <div className="w-full">
        <PlotSlab scene={props.scene} frame="rank">
          <RankRows
            chart={props.chart}
            dark={dark}
            maxHeight={
              props.fullscreen
                ? "65dvh"
                : props.scene === "tile"
                  ? VIEW_SCENES.tile.rankLimit
                  : (props.maxHeight ?? VIEW_SCENES.card.rankLimit)
            }
            onPointClick={props.onPointClick}
            canOpenPoint={props.canOpenPoint}
            onLabelClick={props.onLabelClick}
            labelClickTitle={props.labelClickTitle}
          />
        </PlotSlab>
      </div>
    );
  }
  return <EChartSurface {...props} dark={dark} />;
}

function EChartSurface({
  chart,
  scene,
  onPointClick,
  canOpenPoint,
  dark,
  fullscreen,
}: ViewChartCanvasProps & { dark: boolean }) {
  const block = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<echarts.ECharts | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ width: 0, height: 0 });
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
  const focused = legendFocus ?? (pinned ? cardFocus : null);
  const hover: Readout | null = index === null ? null : { index };
  const readout = pinned ?? hover;
  useDismiss(pinned !== null, block, () => setPinned(null));

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    // 须显式指定 renderer: "svg"，echarts.init 默认仍使用 canvas
    const created = echarts.init(el, null, { renderer: "svg" });
    instance.current = created;
    return () => {
      instance.current = null;
      created.dispose();
    };
  }, []);

  const pinnedIndex = pinned?.index ?? null;
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const appliedFocus = useRef<number | null>(null);
  useEffect(() => {
    const current = instance.current;
    if (!current) return;
    current.setOption(
      renderOption(chart, {
        dark,
        scene,
        viewport,
        pinned: pinnedIndex,
      }) as Parameters<echarts.ECharts["setOption"]>[0],
      { notMerge: true },
    );
    const activeFocus = focusedRef.current;
    if (activeFocus !== null) {
      current.setOption(renderFocusPatch(chart, activeFocus, dark), { notMerge: false });
    }
    appliedFocus.current = activeFocus;
    applyPin(current, pinnedIndex);
  }, [chart, dark, scene, viewport, pinnedIndex]);
  useEffect(() => {
    if (appliedFocus.current === focused) return;
    instance.current?.setOption(renderFocusPatch(chart, focused, dark), { notMerge: false });
    appliedFocus.current = focused;
  }, [chart, dark, focused]);

  useEffect(() => subscribeReadout(instance.current, setIndex), []);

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
    return observeElementSize(el, (next) => setBounds({ width: next.width, height: next.height }));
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

  const rect = plotRect(scene);
  const plotCanvas = (
    <div
      data-slot="chart-canvas"
      className="relative w-full"
      style={{ height: fullscreen ? "max(320px,60dvh)" : VIEW_SCENES[scene].height }}
    >
      <PlotSlab scene={scene} rect={rect} frame="plot" />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 这一层是 echarts 画布，不是控件；加上控件语义会让读屏器报出一个无法操作的元素 */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: 悬停和钉住是鼠标的增强功能；键盘用户通过表格或导出读取同一份结果 */}
      <div
        className={`absolute inset-0 ${onPointClick ? "cursor-pointer" : ""}`}
        onClick={() => setPinned(pinned ? null : hover)}
        onMouseLeave={() => setIndex(null)}
        onMouseMove={trackPointer}
        ref={container}
      />
    </div>
  );

  return (
    <div ref={block} className="relative w-full">
      <LegendRow
        chart={chart}
        dark={dark}
        expanded={legendExpanded}
        focused={focused}
        onFocus={setLegendFocus}
        onToggleExpanded={() => setLegendExpanded((open) => !open)}
        scene={scene}
      />

      {plotCanvas}
      {chart.model.censored?.length ? (
        <p className="px-4 text-2xs text-secondary" data-censored="true">
          * {chart.model.censored.join("、")} 已排除未满观察窗样本
        </p>
      ) : null}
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
        canOpenPoint={canOpenPoint}
      />
    </div>
  );
}
