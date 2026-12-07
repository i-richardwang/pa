import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  GraphicComponent,
  GridComponent,
  MarkPointComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import {
  chartMarkerClass,
  focusedColor,
  legendRowClass,
  RANK_ROW,
  themedColor,
} from "../chart_config.ts";
import { plotRect, renderOption, type Viewport } from "../compiler/chart_render.ts";
import { formatSeriesValue } from "../compiler/format.ts";
import { legendShares, readoutModel, type ReadoutModel } from "../compiler/readout.ts";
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
  PieChart,
  GraphicComponent,
  GridComponent,
  MarkPointComponent,
  TooltipComponent,
  SVGRenderer,
]);

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// 配合 renderOption 的 triggerOn: "none"：钉住时由 showTip 固定轴指针位置
export function applyPin(
  instance: Pick<echarts.ECharts, "dispatchAction"> | null,
  chart: Pick<ViewChart, "model">,
  pinned: number | null,
): void {
  if (!instance || chart.model.pointer !== "axis") return;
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

type Readout = { index: number; x: number; y: number };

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
  chart: Pick<ViewChart, "model">,
  onIndex: (index: number | null) => void,
): (() => void) | undefined {
  if (!instance) return;
  const report = (...args: unknown[]) => {
    const params = args[0] as { dataIndex?: number } | undefined;
    onIndex(typeof params?.dataIndex === "number" ? params.dataIndex : null);
  };
  const leave = () => onIndex(null);
  // 须缓存 zr 引用用于清理：前置 effect 先执行 dispose()，卸载时再调 getZr() 会失效
  const zr = instance.getZr();
  if (chart.model.pointer === "item") {
    instance.on("mouseover", report);
    instance.on("mouseout", leave);
  } else {
    instance.on("updateAxisPointer", report);
  }
  zr.on("globalout", leave);
  return () => {
    if (!instance.isDisposed?.()) {
      instance.off("mouseover", report);
      instance.off("mouseout", leave);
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
  const { legend: items, latest, pointer } = chart.model;
  // 饼图无坐标轴标签，仅单扇区时也需显示图例
  if (pointer === "item" ? items.length === 0 : items.length < 2) return null;
  const shares = pointer === "item" ? legendShares(chart.model) : null;
  const latestOf = (index: number) => (latest ? items[index]?.values[latest.index] : undefined);

  const crowded = pointer !== "item" && items.length > COLLAPSED_LEGEND_ITEMS;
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
        <p className="hidden text-secondary text-2xs pointer-coarse:col-span-2 pointer-coarse:block">
          {latest.label}
        </p>
      )}
      {visibleItems.map(({ item, index: i, key }) => (
        <button
          className="flex min-w-0 cursor-pointer items-start gap-1.5 rounded-sm border-0 bg-transparent p-0 text-left text-secondary text-2xs pa-focus"
          key={key}
          onBlur={() => onFocus(null)}
          onFocus={() => onFocus(i)}
          onMouseEnter={() => onFocus(i)}
          onMouseLeave={() => onFocus(null)}
          type="button"
        >
          <span
            aria-hidden="true"
            className={chartMarkerClass()}
            style={{ backgroundColor: themedColor(focusedColor(item.color, i, focused), dark) }}
          />
          <span className="flex min-w-0 flex-col">
            <span className={`truncate ${focused === i ? "text-primary" : ""}`}>{item.name}</span>
            {latestOf(i) != null && (
              <span className="hidden truncate font-book text-base text-primary tabular-nums pointer-coarse:block">
                {formatSeriesValue(latestOf(i) as number, item.format, item.decimals)}
              </span>
            )}
          </span>
          {shares?.[i] != null && (
            <span className="font-normal text-tertiary tabular-nums">{shares[i]}</span>
          )}
        </button>
      ))}
      {crowded && (
        <button
          aria-expanded={expanded}
          className="inline-flex cursor-pointer items-center gap-0.5 rounded-sm border-0 bg-transparent px-1 py-0.5 text-2xs text-gray-stronger hover:bg-trans-5 pa-focus"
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
  onClose,
  onFocus,
  onOpenPoint,
  canOpenPoint,
}: {
  chart: ViewChart;
  dark: boolean;
  readout: Readout | null;
  pinned: boolean;
  bounds: { width: number; height: number };
  onClose: () => void;
  onFocus: (series: number | null) => void;
  onOpenPoint?: (point: ChartRecordPoint) => void;
  canOpenPoint?: (point: ChartRecordPoint) => boolean;
}) {
  const card = useRef<HTMLDivElement>(null);
  const model: ReadoutModel | null = readout ? readoutModel(chart, readout.index) : null;
  const { held, open } = useFloatingPresence(
    model && readout ? { model, readout } : null,
    READOUT_FADE,
  );

  // 直接写 DOM 样式，避免 mousemove 期间写入 state 触发重渲染循环
  useIsomorphicLayoutEffect(() => {
    const node = card.current;
    if (!node || !held) return;
    const { left, top } = readoutPosition(
      held.readout,
      { width: node.offsetWidth, height: node.offsetHeight },
      bounds,
    );
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
  });

  if (!held) return null;
  return (
    <div
      ref={card}
      className={`absolute z-10 transition-opacity motion-reduce:transition-none ${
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
  onPointClick?: (point: ChartRecordPoint) => void;
  canOpenPoint?: (point: ChartRecordPoint) => boolean;
};

const CARD_MAX_VISIBLE_ROWS = 8;
const CARD_SCROLL_MAX_HEIGHT = RANK_ROW.height * CARD_MAX_VISIBLE_ROWS;
const RANK_CARD_BOTTOM_GAP = 12;

export function ViewChartCanvas(props: ViewChartCanvasProps) {
  const dark = useDarkTheme();
  const { fill } = VIEW_SCENES[props.scene];
  if (props.chart.layout === "rank") {
    const rect = plotRect(props.chart, props.scene);
    // 非 fill 场景（card）须在净排行高度之外叠加 PlotSlab 留白与边框，避免末尾行被裁切
    const rankRect = fill ? rect : { ...rect, bottom: RANK_CARD_BOTTOM_GAP };
    const innerHeight = Math.min(props.chart.height, CARD_SCROLL_MAX_HEIGHT);
    return (
      <div
        className={fill ? "relative h-full min-h-0 w-full" : "relative w-full"}
        style={fill ? undefined : { height: innerHeight + rankRect.top + rankRect.bottom + 2 }}
      >
        <PlotSlab scene={props.scene} rect={rankRect}>
          <RankRows
            chart={props.chart}
            dark={dark}
            onPointClick={props.onPointClick}
            canOpenPoint={props.canOpenPoint}
          />
        </PlotSlab>
      </div>
    );
  }
  // 滚动区会改变绘图容器所在层级，而 echarts 只在挂载时绑定容器，切换时须整体重挂。
  return (
    <EChartSurface
      {...props}
      dark={dark}
      fill={fill}
      key={props.chart.scrollable ? "scroll" : "fixed"}
    />
  );
}

function EChartSurface({
  chart,
  scene,
  onPointClick,
  canOpenPoint,
  dark,
  fill,
}: ViewChartCanvasProps & { dark: boolean; fill: boolean }) {
  const block = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<echarts.ECharts | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ width: 0, height: 0 });
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [legendFocus, setLegendFocus] = useState<number | null>(null);
  const [cardFocus, setCardFocus] = useState<number | null>(null);
  const [index, setIndex] = useState<number | null>(null);
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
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
  const hover: Readout | null = index === null ? null : { index, ...pointer };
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
  useEffect(() => {
    const current = instance.current;
    if (!current) return;
    current.setOption(
      renderOption(chart, {
        dark,
        scene,
        viewport,
        focused,
        pinned: pinnedIndex,
      }) as Parameters<echarts.ECharts["setOption"]>[0],
      { notMerge: true },
    );
    applyPin(current, chart, pinnedIndex);
  }, [chart, dark, scene, viewport, focused, pinnedIndex]);

  useEffect(() => subscribeReadout(instance.current, chart, setIndex), [chart]);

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
    setPointer({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  };

  const rect = plotRect(chart, scene);
  const scrollable = chart.scrollable === true;
  const plotCanvas = (
    <div
      className={fill && !scrollable ? "relative min-h-0 w-full flex-1" : "relative w-full"}
      style={
        scrollable
          ? { height: chart.height, minHeight: "100%" }
          : fill
            ? undefined
            : { height: chart.height }
      }
    >
      <PlotSlab scene={scene} rect={rect} />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 这一层是 echarts 画布，不是控件；加上控件语义会让读屏器报出一个无法操作的元素 */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: 悬停和钉住是鼠标的增强功能；键盘用户通过表格或导出读取同一份结果 */}
      <div
        className="absolute inset-0"
        onClick={() => setPinned(pinned ? null : hover)}
        onMouseLeave={() => setIndex(null)}
        onMouseMove={trackPointer}
        ref={container}
      />
    </div>
  );

  return (
    <div
      ref={block}
      className={`relative ${fill ? "flex h-full min-h-0 w-full flex-col" : "w-full"}`}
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

      {scrollable ? (
        <div
          className="min-h-0 w-full flex-1 overflow-y-auto"
          style={fill ? undefined : { maxHeight: CARD_SCROLL_MAX_HEIGHT }}
          data-slot="chart-scroll-area"
        >
          {plotCanvas}
        </div>
      ) : (
        plotCanvas
      )}
      <ReadoutLayer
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
