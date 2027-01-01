import {
  formatMeasureValue,
  formatTick,
  axisPeriods,
  unitLabel,
  isPercent,
} from "@pa/kernel/protocol";
import type { ChartInk } from "../chart_config.ts";
import type { ChartModel, ChartSeries } from "../components/ViewModels.ts";
import { CHART_CHROME, FONT_FAMILY } from "../design_tokens.ts";
import { parseHex } from "./color.ts";

type Option = Record<string, unknown>;

export type Viewport = { width: number; height: number };
export type RenderState = {
  ink: ChartInk;
  viewport: Viewport;
  reducedMotion?: boolean;
  /** Category labels answer a click. */
  labelAction?: boolean;
};
type Rect = { left: number; right: number; top: number; bottom: number };

export const seriesId = (index: number) => `s:${index}`;
export const haloId = (index: number) => `halo:${index}`;
/** The immature end of a trend line, drawn apart from its settled part. */
export const tailId = (index: number) => `tail:${index}`;

const isReference = (s: ChartSeries) => s.pair !== undefined;

const CURRENT_Z = 100;
const FOCUSED_BAR_Z = 300;
/** Lines and their halos always render above bars in mixed bar+line charts. */
const LINE_Z = 400;
const FOCUSED_LINE_Z = 1000;
/** Points of a second quantity stand on the bars and lines, so neither may cover them. */
const POINTS_Z = 1500;
/** Marks lie over every series, whichever of them is in focus. */
const MARKS_Z = 2000;
const seriesZ = (s: ChartSeries, index: number, focused = false) => {
  if (s.mark === "point") return POINTS_Z + index;
  if (s.mark === "line") {
    return focused
      ? FOCUSED_LINE_Z + 2 * index + 2
      : LINE_Z + 2 * index + 2 + (isReference(s) ? 0 : CURRENT_Z);
  }
  return focused ? FOCUSED_BAR_Z + 2 * index + 2 : 2 * index + 2 + (isReference(s) ? 0 : CURRENT_Z);
};

const POINT = { size: 6, stroke: 1.5 } as const;
// 衬底圆点比数据点大一圈，在线条交叠处留出与绘图面同色的描边环。
const POINT_HALO_SIZE = POINT.size + 3 * POINT.stroke;
/** Readings closer than this are drawn as the line alone; the pointer still finds each of them. */
const SYMBOL_SPACING = 22;
const TICK_SPACING = 64;
const MAX_TICKS = 6;
const AXIS_CAPTION = 24;
const TICK_FONT = 12;
const TICK_CHAR = 7.25;
const TICK_GAP = 10;
/** Above the highest tick stands half of its label. */
const HEADROOM = 10;
const LABEL_FONT = TICK_FONT;
const CAPTION_WIDTH = 160;
const LABEL_LINE = 28;

/** Up to this many lines carry their latest value at their end. */
const MAX_END_LABELS = 4;
const END_LABEL_LINE = 16;
const LABEL = { gap: 12, wide: LABEL_FONT, narrow: TICK_CHAR } as const;
/** A category name takes up to two lines: cut short past four characters each, or whole past two. */
const NAME = { lineHeight: 15, legible: 4 * LABEL.wide, shortest: 2 * LABEL.wide } as const;
const LOCK = { width: 9, height: 11, lift: 9, gap: 2 } as const;
const LOCK_PATH =
  "path://M6 7V5a4 4 0 1 1 8 0v2h1a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h1zm2 0h4V5a2 2 0 1 0-4 0v2z";

const hasBars = (model: ChartModel) => model.series.some((s) => s.mark === "bar");

// 取整规则与 ECharts 的刻度间隔一致：首位按 1、2、3、5、10 就近取值。
function niceStep(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(value));
  const lead = value / unit;
  return (lead < 1.5 ? 1 : lead < 2.5 ? 2 : lead < 4 ? 3 : lead < 7 ? 5 : 10) * unit;
}

function axisRange(model: ChartModel, axis: number): { low: number; high: number } {
  const values = model.series
    .filter((s) => s.axis === axis)
    .flatMap((s) => s.values.filter((v) => v !== null));
  return { low: Math.min(0, ...values), high: Math.max(0, ...values) };
}

/**
 * Width the tick labels of one value axis need: the widest label over every tick count the axis can
 * take, so the plot keeps its place while its height changes.
 */
function axisGutter(model: ChartModel, axis: number): number {
  const { low, high } = axisRange(model, axis);
  const span = high - low || 1;
  const sample = model.series.find((s) => s.axis === axis) ?? {};
  // 双轴对齐刻度时，次轴可能多出一格。
  const spare = model.axes.length > 1 ? 1 : 0;
  let widest = 0;
  for (let count = 1; count <= MAX_TICKS; count++) {
    const step = niceStep(span / count);
    const last = Math.ceil((low + span) / step) + spare;
    for (let i = Math.floor(low / step); i <= last; i++)
      widest = Math.max(widest, [...formatTick(i * step, sample)].length);
  }
  return Math.ceil(widest * TICK_CHAR) + TICK_GAP;
}

/** Width a text takes at the size of the chart's labels. */
export const labelWidth = (label: string) =>
  [...label].reduce((sum, char) => sum + (char > "\u2e80" ? LABEL.wide : LABEL.narrow), 0);

/** Which values the lines carry at their end, and the column to the right of the plot for them. */
type EndLabels = { series: ReadonlySet<number>; width: number };
const NO_END_LABELS: EndLabels = { series: new Set(), width: 0 };

/**
 * The latest value of each line stands at its end when the line ends with the plot, there are few
 * lines and their ends lie apart; otherwise the legend and the readout tell them.
 */
function endLabels(model: ChartModel, height: number): EndLabels {
  const lines = model.series.flatMap((s, i) => (isReference(s) ? [] : [{ s, i }]));
  const last = model.latest?.index;
  if (
    model.axes.length > 1 ||
    last !== model.categories.length - 1 ||
    lines.length > MAX_END_LABELS ||
    lines.some(({ s }) => s.mark !== "line")
  )
    return NO_END_LABELS;
  const { low, high } = axisRange(model, 0);
  const ends = lines
    .flatMap(({ s, i }) => {
      const value = s.censored?.includes(model.categories[last]!.label) ? null : s.values[last];
      return value == null ? [] : [{ i, value, text: formatMeasureValue(value, s) }];
    })
    .toSorted((a, b) => a.value - b.value);
  const apart = (END_LABEL_LINE * (high - low || 1)) / Math.max(1, height);
  if (ends.some(({ value }, k) => k > 0 && value - ends[k - 1]!.value < apart))
    return NO_END_LABELS;
  return {
    series: new Set(ends.map(({ i }) => i)),
    width: Math.max(0, ...ends.map(({ text }) => labelWidth(text))) + TICK_GAP,
  };
}

/** Which clocks are named below the plot: the first, the latest and as many evenly between as fit. */
type TimeLabels = { labels: string[]; drawn: (index: number) => boolean };

function timeLabels(model: ChartModel, width: number): TimeLabels {
  const count = model.categories.length;
  const star = (label: string, i: number) =>
    model.censored?.includes(model.categories[i]!.label) ? `${label} *` : label;
  const points = model.categories.map(({ label }) => label);
  const column = width > 0 ? width / Math.max(1, count - (hasBars(model) ? 0 : 1)) : Infinity;
  const name = (drawn: TimeLabels["drawn"]) => {
    const labels = axisPeriods(points, drawn).map(star);
    const shown = labels.flatMap((label, i) => (drawn(i) ? [{ i, size: labelWidth(label) }] : []));
    const crowded = shown.some(({ i, size }, k) => {
      const before = shown[k - 1];
      return before && (size + before.size) / 2 + LABEL.gap > (i - before.i) * column;
    });
    return { labels, drawn, crowded };
  };
  for (let steps = count - 1; steps > 0; steps--) {
    // Neighbours named in one place and skipped in the next would read as missing periods.
    if (steps < count - 1 && steps > (count - 1) / 2) continue;
    const at = Array.from({ length: steps + 1 }, (_, k) => Math.round((k * (count - 1)) / steps));
    const even = name((i) => at.includes(i));
    if (!even.crowded) return even;
  }
  return name((i) => i === count - 1);
}

/** How the categories are named below the plot, and whether each name can be told by its part. */
type NameLabels = { labels: string[]; lines: number; legible: boolean };

const words = new Intl.Segmenter("zh", { granularity: "word" });

/** A name on up to two lines of one width, broken between words; what is left over is cut short. */
function wrapName(name: string, width: number): string {
  const pieces = Array.from(words.segment(name), ({ segment }) => segment).flatMap((word) =>
    labelWidth(word) > width ? [...word] : [word],
  );
  const fits = (from: number, to: number) => labelWidth(pieces.slice(from, to).join("")) <= width;
  let split = pieces.length;
  while (split > 1 && !fits(0, split)) split--;
  if (split === pieces.length) return name;
  // A single character left alone on the second line takes the word before it along.
  if (split > 1 && [...pieces.slice(split).join("")].length === 1 && fits(split - 1, pieces.length))
    split--;
  const second = [...pieces.slice(split).join("").trimStart()];
  if (labelWidth(second.join("")) > width) {
    while (second.length > 0 && labelWidth(`${second.join("")}…`) > width) second.pop();
    second.push("…");
  }
  return `${pieces.slice(0, split).join("").trimEnd()}\n${second.join("")}`;
}

function nameLabels(model: ChartModel, width: number): NameLabels {
  const labels = model.categories.map(({ label }) => label);
  const room = width / Math.max(1, labels.length) - LABEL.gap;
  if (width <= 0 || Math.max(0, ...labels.map(labelWidth)) <= room)
    return { labels, lines: 1, legible: true };
  const wrapped = labels.map((label) => wrapName(label, room));
  const whole = wrapped.every((name, i) => !name.endsWith("…") || labels[i]!.endsWith("…"));
  return {
    labels: wrapped,
    lines: wrapped.some((name) => name.includes("\n")) ? 2 : 1,
    legible: room >= NAME.legible || (whole && room >= NAME.shortest),
  };
}

/** Only separate homogeneous line/bar axes. Axis order follows the query, not screen order. */
function upperTrack(model: ChartModel): number | undefined {
  if (!model.temporal || model.axes.length !== 2) return;
  const line = model.series.find((s) => s.mark === "line")?.axis;
  if (
    line === undefined ||
    !hasBars(model) ||
    model.series.some((s) => s.mark !== (s.axis === line ? "line" : "bar"))
  )
    return;
  const lines = model.series.find((s) => s.axis === line)!;
  const bars = model.series.find((s) => s.axis !== line)!;
  if (lines.quantity === "stock" && bars.quantity === "flow") return line;
  if (isPercent(lines) !== isPercent(bars) || unitLabel(lines) !== unitLabel(bars)) return;
  const peaks = model.axes.map((_, i) => {
    const { low, high } = axisRange(model, i);
    return Math.max(-low, high);
  });
  if (Math.max(...peaks) > 0 && Math.max(...peaks) >= 10 * Math.min(...peaks)) return line;
}

type Layout = {
  tracks?: Rect[];
  grid: Rect;
  plot: Viewport;
  ends: EndLabels;
  direct?: string[];
  tag?: boolean;
  /** The one of the two that names what lies below the plot. */
  time?: TimeLabels;
  names?: NameLabels;
};

/** Direct readings replace the scale only when every period and value can be shown.
 * Keep axes for signed, incomplete, protected and comparative data. */
function directLayout(model: ChartModel, viewport: Viewport): Layout | undefined {
  const [s] = model.series;
  const count = model.categories.length;
  if (
    !s ||
    !model.temporal ||
    model.series.length !== 1 ||
    model.axes.length !== 1 ||
    s.mark === "point" ||
    isReference(s) ||
    count < 2 ||
    model.latest?.index !== count - 1 ||
    s.censored?.length ||
    model.censored?.length ||
    s.suppressed?.some(Boolean) ||
    viewport.height < 110 ||
    count * 24 > viewport.width
  )
    return;
  const direct: string[] = [];
  for (const value of s.values) {
    if (value === null || value < 0) return;
    direct.push(formatMeasureValue(value, s));
  }
  const labels = axisPeriods(
    model.categories.map((c) => c.label),
    () => true,
  );
  const band = s.mark === "bar";
  const values = direct.map(labelWidth);
  // The year can sit below its period. Never drop a year at a calendar boundary.
  for (const stacked of [false, true]) {
    const names = stacked
      ? labels.map((label) => label.replace(/^(\d{4}年)\s*(.+)$/, "$2\n$1"))
      : labels;
    if (stacked && !names.some((name) => name.includes("\n"))) break;
    const dates = names.map((name) => Math.max(...name.split("\n").map(labelWidth)));
    // Reserve the selection pill at either edge, even when reading the other end.
    const edge = (i: number) => Math.ceil(Math.max(dates[i]! + 12, values[i]!) / 2) + 2;
    const pad = (i: number) =>
      band ? Math.max(2, edge(i) - Math.floor(viewport.width / (2 * count)) + 2) : edge(i);
    const left = pad(0),
      right = pad(count - 1);
    const width = viewport.width - left - right;
    const step = width / (band ? count : count - 1);
    const fits = (row: number[], gap: number) =>
      row.every((w, i) => i === 0 || step >= (w + row[i - 1]!) / 2 + gap);
    if (!fits(dates, 10) || !fits(values, LABEL.gap)) continue;
    if (band && (left + step / 2 < edge(0) || right + step / 2 < edge(count - 1))) continue;
    const grid = { left, right, top: 26, bottom: stacked ? 48 : 32 };
    if (viewport.height - grid.top - grid.bottom < 50) continue;
    return {
      direct,
      grid,
      plot: { width, height: viewport.height - grid.top - grid.bottom },
      ends: NO_END_LABELS,
      time: { labels: names, drawn: () => true },
    };
  }
}

/** Where the plot lies: beside its tick labels and end values, above the names of its categories. */
export function chartLayout(
  model: ChartModel,
  viewport: Viewport,
  labels: ChartInk["labels"] = "axis",
): Layout {
  if (labels === "direct") {
    const layout = directLayout(model, viewport);
    if (layout) return layout;
  }
  const dual = model.axes.length > 1;
  const tag =
    labels === "tag" &&
    model.temporal &&
    model.series.length === 1 &&
    model.series[0]?.mark === "line" &&
    viewport.width >= 240;
  const top = dual ? AXIS_CAPTION : tag ? 13 : HEADROOM;
  const heightAbove = (bottom: number) => Math.max(0, viewport.height - top - bottom);
  const ends = labels === "direct" ? NO_END_LABELS : endLabels(model, heightAbove(LABEL_LINE));
  const upper = upperTrack(model);
  const gutter = Math.max(axisGutter(model, 0), upper !== undefined ? axisGutter(model, 1) : 0);
  const inner =
    upper !== undefined
      ? 0
      : dual
        ? axisGutter(model, 1)
        : ends.width + (tag && ends.width ? 14 : 0);
  const time = model.temporal
    ? timeLabels(model, Math.max(0, viewport.width - gutter - inner))
    : undefined;
  // 柱图首尾月份距边界已有半个列宽，仅补足标签伸出绘图区的部分。
  const band = hasBars(model);
  const halfColumn = band
    ? Math.max(0, viewport.width - gutter - inner) / (2 * Math.max(1, model.categories.length))
    : 0;
  const overhang = (label = "") =>
    time && (!band || viewport.width > 0)
      ? Math.max(0, Math.ceil(labelWidth(label) / 2 - halfColumn) + 2)
      : 0;
  const left = Math.max(gutter, time?.drawn(0) ? overhang(time.labels[0]) : 0);
  const right = Math.max(inner, overhang(time?.labels.at(-1)), POINT.size);
  const width = Math.max(0, viewport.width - left - right);
  const names = time ? undefined : nameLabels(model, width);
  const bottom = LABEL_LINE + ((names?.lines ?? 1) - 1) * NAME.lineHeight;
  const room = Math.max(0, heightAbove(bottom) - AXIS_CAPTION - HEADROOM);
  const upperHeight = Math.round(room * 0.4);
  const tracks =
    upper === undefined
      ? undefined
      : model.axes.map((_, i) =>
          i === upper
            ? { left, right, top, bottom: viewport.height - top - upperHeight }
            : { left, right, top: top + upperHeight + AXIS_CAPTION + HEADROOM, bottom },
        );
  return {
    tracks,
    grid: { left, right, top, bottom },
    plot: { width, height: heightAbove(bottom) },
    ends,
    tag,
    ...(time && { time }),
    ...(names && { names }),
  };
}

/** Whether a chart this wide can name every category below its own column. */
export function namesFit(model: ChartModel, width: number): boolean {
  return chartLayout(model, { width, height: 0 }).names?.legible ?? true;
}

function withAlpha(color: string, alpha: number): string | null {
  const rgb = parseHex(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : null;
}

function areaGradient(
  color: string,
  { opacity, end }: NonNullable<ChartInk["line"]["fill"]>,
): Option {
  const top = withAlpha(color, opacity);
  const bottom = withAlpha(color, 0);
  if (!top || !bottom) return { color, opacity };
  return {
    color: {
      type: "linear",
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: top },
        { offset: end, color: bottom },
      ],
    },
  };
}

/** Where the immature end of a trend starts; none unless the immature clocks are its last ones. */
function tailStart({ categories, censored }: ChartModel, series: ChartSeries): number | undefined {
  censored = series.censored ?? censored;
  if (!censored?.length) return undefined;
  const start = categories.length - censored.length;
  const trailing = categories.slice(start).every(({ label }) => censored.includes(label));
  return trailing ? start : undefined;
}

/** The part of a series drawn as settled. Each side has its own observation window. */
function settledValues(s: ChartSeries, tail: number | undefined): (number | null)[] {
  return tail === undefined ? s.values : s.values.map((value, j) => (j < tail ? value : null));
}

/** A comparison bar is an outlined tint, so it never reads as one more current bar. */
export function referenceFill(color: string): string {
  return withAlpha(color, 0.2) ?? "transparent";
}

/** Where a line breaks over a protected point: midway between the readings on either side of it. */
function breakHeight({ mark, values }: ChartSeries, at: number): number | undefined {
  if (mark !== "line") return undefined;
  const beside = [
    values.slice(0, at).findLast((value) => value !== null),
    values.slice(at + 1).find((value) => value !== null),
  ].filter((value) => value != null);
  return beside.length ? beside.reduce((sum, value) => sum + value, 0) / beside.length : undefined;
}

type Paint = RenderState & {
  layout: Layout;
  showSymbol: boolean;
  fill: ChartInk["line"]["fill"];
};

/** Whether the readings lie far enough apart for each to be drawn as a point of its line. */
function showsPoints(model: ChartModel, { plot }: Layout, ink: ChartInk): boolean {
  if (!model.temporal) return true;
  if (ink.line.points === "cursor") return false;
  // 多条走势叠在一起时，点只用来指示正在读的那一期、末期和无法连线的读数。
  if (model.categories.length > 4 && model.series.filter((s) => s.mark === "line").length > 1)
    return false;
  return plot.width <= 0 || model.categories.length <= plot.width / SYMBOL_SPACING;
}

/**
 * Everything of one series that its display color decides. The first paint and every focus change
 * derive it alike, so a focus change is a patch of these fields and never a rebuild.
 */
function seriesStyle(model: ChartModel, index: number, shown: string, paint: Paint): Option {
  const s = model.series[index]!;
  const surface = paint.ink.tone(CHART_CHROME.surface);
  const { viewport } = paint;
  const { ends, tracks, direct, tag } = paint.layout;
  const { line, bar } = paint.ink;
  const grid = tracks?.[s.axis] ?? paint.layout.grid;
  const floor = viewport.height > 0 ? viewport.height - grid.bottom - LOCK.lift : undefined;
  const marks: Option[] = (s.suppressed ?? []).flatMap((hidden, j) => {
    if (!hidden) return [];
    const height = breakHeight(s, j);
    // 同一位置有多条系列在底线受保护时，锁标自下而上逐个叠放。
    const below = model.series
      .slice(0, index)
      .filter(
        (other) =>
          (!tracks || other.axis === s.axis) &&
          other.suppressed?.[j] &&
          breakHeight(other, j) === undefined,
      ).length;
    return [
      {
        name: "protected",
        coord: [j, height ?? 0],
        ...(height === undefined &&
          floor !== undefined && { y: floor - below * (LOCK.height + LOCK.gap) }),
        symbol: LOCK_PATH,
        symbolSize: [LOCK.width, LOCK.height],
        // Among several series a lock belongs to one of them.
        itemStyle: {
          color: model.series.length > 1 ? shown : paint.ink.tone(CHART_CHROME.axisText),
          borderWidth: 0,
        },
      },
    ];
  });
  const markLatest =
    line.points !== "cursor" &&
    !isReference(s) &&
    model.latest &&
    !(s.censored ?? model.censored)?.includes(model.latest.label)
      ? model.latest.index
      : undefined;
  if (s.mark === "line" && markLatest !== undefined && s.values[markLatest] != null)
    marks.push({
      name: "latest",
      coord: [markLatest, s.values[markLatest]],
      symbol: line.points === "solid" ? "rect" : "circle",
      symbolSize: 9,
      itemStyle: { color: shown, borderColor: surface, borderWidth: 2 },
      ...(ends.series.has(index) && {
        label: {
          show: true,
          position: "right",
          distance: 5,
          formatter: formatMeasureValue(s.values[markLatest], s),
          color: tag ? surface : paint.ink.tone(CHART_CHROME.labelText),
          fontSize: LABEL_FONT,
          fontWeight: tag ? 600 : 450,
          ...(tag && { backgroundColor: paint.ink.accent, padding: [3, 6] }),
        },
      }),
    });
  if (direct) {
    const peak = Math.max(...s.values.map((v) => v ?? 0));
    direct.forEach((text, j) => {
      const v = s.values[j]!;
      const dip =
        s.mark === "line" &&
        v < (s.values[j - 1] ?? v) &&
        v < (s.values[j + 1] ?? v) &&
        v > peak * 0.5 &&
        paint.layout.plot.height >= 100;
      marks.push({
        name: "reading",
        coord: [j, v],
        symbol: "circle",
        symbolSize: 1,
        itemStyle: { color: "transparent", borderWidth: 0 },
        label: {
          show: true,
          position: dip ? "bottom" : "top",
          distance: 8,
          color: paint.ink.tone(CHART_CHROME.axisText),
          fontWeight: 400,
          fontSize: LABEL_FONT,
          formatter: text,
          textBorderColor: surface,
          textBorderWidth: 3,
        },
      });
    });
  }
  // 前后都没有读数的点连不成线，点稀疏时由数据点画出，点密集时在此单独标出。
  if (s.mark === "line" && !paint.showSymbol)
    s.values.forEach((value, j) => {
      if (value === null || j === markLatest || s.values[j - 1] != null || s.values[j + 1] != null)
        return;
      marks.push({
        name: "isolated",
        coord: [j, value],
        symbol: "circle",
        symbolSize: POINT.size,
        itemStyle: { color: shown, borderWidth: 0 },
      });
    });
  const markPoint = marks.length
    ? {
        markPoint: {
          z: MARKS_Z,
          silent: true,
          label: { show: false },
          emphasis: { label: { show: false } },
          data: marks,
        },
      }
    : {};
  if (s.mark === "bar") {
    const { radius } = bar;
    const itemStyle = {
      ...(isReference(s)
        ? {
            color: referenceFill(shown),
            borderColor: shown,
            borderWidth: 1,
          }
        : { color: shown, ...(direct && { opacity: 0.78 }) }),
      borderRadius: [radius, radius, 0, 0],
    };
    const emphasisItemStyle = direct
      ? { color: shown, opacity: 1 }
      : isReference(s)
        ? {
            color: referenceFill(shown),
            borderColor: shown,
            borderWidth: 2,
          }
        : {
            color: shown,
            borderColor: paint.ink.tone(CHART_CHROME.labelText),
            borderWidth: 2,
          };
    return { itemStyle, emphasis: { itemStyle: emphasisItemStyle }, ...markPoint };
  }
  if (s.mark === "point")
    return {
      lineStyle: { width: 0, color: shown },
      itemStyle: { color: shown, borderColor: surface, borderWidth: POINT.stroke },
      emphasis: { scale: 1.3, itemStyle: { color: shown, borderColor: surface } },
      ...markPoint,
    };
  const solid = line.points === "solid" && !isReference(s);
  return {
    lineStyle: isReference(s)
      ? { width: 1.5, color: shown, type: [4, 3] }
      : { width: line.width, color: shown, cap: solid ? "butt" : "round", join: "round" },
    itemStyle: {
      color: solid ? shown : surface,
      borderColor: solid ? surface : shown,
      borderWidth: POINT.stroke,
    },
    ...(paint.fill && !isReference(s) && { areaStyle: areaGradient(shown, paint.fill) }),
    emphasis: {
      scale: 1.35,
      // 显式指定线色，防止 ECharts 悬停时自动提亮颜色
      lineStyle: { color: shown },
      itemStyle: { color: shown, borderColor: surface, borderWidth: POINT.stroke },
    },
    ...markPoint,
  };
}

function tailStyle(shown: string, paint: Paint): Option {
  return {
    lineStyle: { width: paint.ink.line.width, color: shown, type: [4, 4], opacity: 0.55 },
    itemStyle: {
      color: paint.ink.tone(CHART_CHROME.surface),
      borderColor: shown,
      borderWidth: 1,
      opacity: 0.7,
    },
  };
}

function paintOf(model: ChartModel, state: RenderState): Paint {
  const layout = chartLayout(model, state.viewport, state.ink.labels);
  const { fill } = state.ink.line;
  const [first] = model.series;
  const eligible =
    model.temporal &&
    first?.mark === "line" &&
    (fill?.scope === "current"
      ? model.series.filter((s) => !isReference(s)).length === 1
      : model.series.length === 1 && first.values.every((v) => v === null || v >= 0));
  return {
    ...state,
    layout,
    showSymbol: showsPoints(model, layout, state.ink),
    fill: eligible ? fill : null,
  };
}

/** Series in drawing order: a reference comes before the series it mirrors, so it sits left of it. */
export function drawingOrder(model: ChartModel): number[] {
  return model.series.flatMap((s, i) =>
    isReference(s) ? [] : [...model.series.flatMap((r, j) => (r.pair === i ? [j] : [])), i],
  );
}

function valueAxis(model: ChartModel, index: number, paint: Paint): Option {
  const axis = model.axes[index]!;
  const { plot } = paint.layout;
  const track = paint.layout.tracks?.[index];
  const height = track ? paint.viewport.height - track.top - track.bottom : plot.height;
  const side = track || index === 0 ? "left" : "right";
  const sample = model.series.find((s) => s.axis === index);
  const dual = model.axes.length > 1;
  const { grid } = paint.ink;
  const text =
    track || axis.series === undefined
      ? paint.ink.tone(CHART_CHROME.axisText)
      : paint.ink.series(axis.series);
  return {
    type: "value",
    ...(paint.layout.direct && { show: false }),
    // 单轴的指标由标题、指标选择或图例说明；只有两条轴须各自标出单位。
    ...(dual && {
      alignTicks: !track,
      ...(track && { gridIndex: index, position: "left", scale: sample?.mark === "line" }),
      name: track ? `${sample?.mark === "line" ? "折线" : "柱状"} · ${axis.title}` : axis.title,
      nameLocation: "end",
      nameGap: 10,
      nameTextStyle: {
        align: side,
        color: text,
        fontSize: TICK_FONT,
        width: plot.width > 0 ? Math.floor(plot.width / (track ? 1 : 2)) : CAPTION_WIDTH,
        overflow: "truncate",
      },
    }),
    splitNumber:
      height > 0 ? Math.min(MAX_TICKS, Math.max(2, Math.round(height / TICK_SPACING))) : 4,
    axisLabel: {
      hideOverlap: true,
      color: text,
      fontWeight: 400,
      fontSize: TICK_FONT,
      margin: TICK_GAP - 2,
      formatter: (value: number) => formatTick(value, sample ?? {}),
    },
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine:
      !paint.layout.direct && (track || index === 0)
        ? {
            show: true,
            lineStyle: {
              color: paint.ink.tone(CHART_CHROME.gridLine),
              width: 1,
              ...(grid === "auto" && (track || model.temporal) && { type: [2, 3] }),
            },
          }
        : { show: false },
  };
}

/** The complete ECharts option of a cartesian chart model at one size and theme. */
export function chartOption(model: ChartModel, state: RenderState): Option {
  const paint = paintOf(model, state);
  const { grid, time, names, tracks, direct } = paint.layout;
  const ruled = state.ink.grid === "ruled";
  const bars = hasBars(model);
  const crossed = model.axes.findIndex((_, i) => {
    const { low, high } = axisRange(model, i);
    return low < 0 && high > 0;
  });
  const { showSymbol } = paint;
  const smooth =
    model.temporal && !tracks && model.series.length === 1 ? state.ink.line.smooth : false;

  const series: Option[] = drawingOrder(model).map((i) => {
    const s = model.series[i]!;
    const base = {
      id: seriesId(i),
      name: s.name,
      z: seriesZ(s, i),
      yAxisIndex: s.axis,
      ...(tracks && { xAxisIndex: s.axis }),
      ...seriesStyle(model, i, state.ink.color(model, i), paint),
    };
    if (s.mark === "bar")
      return {
        ...base,
        type: "bar",
        data: s.values.map((value, j) => {
          if (value === null) return value;
          const itemStyle = {
            ...((s.censored ?? model.censored)?.includes(model.categories[j]!.label) && {
              opacity: 0.45,
            }),
            ...(value < 0 && { borderRadius: [0, 0, state.ink.bar.radius, state.ink.bar.radius] }),
          };
          return Object.keys(itemStyle).length > 0 ? { value, itemStyle } : value;
        }),
        barGap: "16%",
        barMaxWidth: state.ink.bar.maxWidth,
        barCategoryGap: state.ink.bar.gap,
      };
    if (s.mark === "point")
      return {
        ...base,
        type: "line",
        data: s.values,
        showSymbol: true,
        symbol: "diamond",
        symbolSize: 10,
      };
    return {
      ...base,
      type: "line",
      data: settledValues(s, tailStart(model, s)),
      smooth,
      showSymbol,
      symbol: "circle",
      symbolSize: isReference(s) ? 3 : POINT.size,
    };
  });
  // 衬底与未满观察期尾段追加在数据系列之后，各自按 id 寻址，不占用模型系列的位置。
  model.series.forEach((s, i) => {
    if (s.mark !== "line") return;
    const tail = tailStart(model, s);
    if (!isReference(s))
      series.push({
        id: haloId(i),
        type: "line",
        data: settledValues(s, tail),
        z: seriesZ(s, i) - 1,
        yAxisIndex: s.axis,
        ...(tracks && { xAxisIndex: s.axis }),
        silent: true,
        smooth,
        showSymbol,
        symbol: "circle",
        symbolSize: POINT_HALO_SIZE,
        lineStyle: { width: paint.ink.line.width + 3, color: paint.ink.tone(CHART_CHROME.surface) },
        itemStyle: { color: paint.ink.tone(CHART_CHROME.surface) },
        emphasis: { disabled: true },
      });
    if (tail !== undefined)
      series.push({
        id: tailId(i),
        type: "line",
        // 从最后一个已满期的点接起，虚线与实线首尾相连；那个点由实线画。
        data: s.values.map((v, j) =>
          j >= tail ? v : j === tail - 1 && v !== null ? { value: v, symbol: "none" } : null,
        ),
        z: seriesZ(s, i),
        yAxisIndex: s.axis,
        ...(tracks && { xAxisIndex: s.axis }),
        silent: true,
        smooth,
        showSymbol: true,
        symbol: "circle",
        symbolSize: POINT.size,
        emphasis: { disabled: true },
        ...tailStyle(state.ink.color(model, i), paint),
      });
  });

  const categoryAxis = (track?: Rect, index = 0) => ({
    ...(track && { gridIndex: index }),
    type: "category",
    data: model.categories.map(({ label }) => label),
    ...(state.labelAction && { triggerEvent: true }),
    boundaryGap: bars || !time,
    axisLabel: {
      show: !direct && (!track || track.bottom === grid.bottom),
      color: paint.ink.tone(CHART_CHROME.axisText),
      fontWeight: 400,
      fontSize: LABEL_FONT,
      margin: 9,
      lineHeight: NAME.lineHeight,
      interval: time ? (i: number) => time.drawn(i) : 0,
      formatter: (_: string, i: number) => (time ?? names)?.labels[i] ?? "",
    },
    axisLine: (
      track
        ? axisRange(model, index).low < 0 && axisRange(model, index).high > 0
        : crossed >= 0
    )
      ? {
          show: true,
          onZero: true,
          onZeroAxisIndex: track ? index : crossed,
          lineStyle: { color: paint.ink.tone(CHART_CHROME.zeroLine), width: 1 },
        }
      : {
          show: !direct,
          lineStyle: {
            color: paint.ink.tone(ruled ? CHART_CHROME.labelText : CHART_CHROME.baseLine),
            width: ruled ? 1.5 : 1,
          },
        },
    axisTick: ruled && time ? { show: true, alignWithLabel: true, length: 4 } : { show: false },
    splitLine: { show: false },
  });
  return {
    textStyle: { fontFamily: FONT_FAMILY },
    animation: !state.reducedMotion,
    animationDuration: 0,
    animationDurationUpdate: 1,
    stateAnimation: { duration: 0 },
    // 刻度、末值与时点标签的位置由 chartLayout 预留，不再由 ECharts 二次收缩绘图区。
    grid: tracks
      ? tracks.map((rect) => ({ ...rect, containLabel: false, outerBoundsMode: "none" }))
      : { containLabel: false, ...grid },
    ...(tracks && { axisPointer: { link: [{ xAxisIndex: "all" }] } }),
    // 启用 tooltip 但关闭 showContent，仅用于驱动 axisPointer 并通过 updateAxisPointer 向自定义读数浮层报出索引。
    tooltip: {
      show: true,
      showContent: false,
      trigger: "axis",
      triggerOn: "mousemove|click",
      axisPointer: bars
        ? { type: "shadow", shadowStyle: { color: paint.ink.tone(CHART_CHROME.pointerBand) } }
        : {
            type: "line",
            lineStyle: {
              color: paint.ink.tone(CHART_CHROME.pointerLine),
              type: "solid",
              width: 1,
            },
          },
    },
    xAxis: tracks ? tracks.map(categoryAxis) : categoryAxis(),
    yAxis: model.axes.map((_, i) => valueAxis(model, i, paint)),
    series,
  };
}

/** Whether series `index` stays lit while `focused` is: itself, its reference or its current. */
export function inFocus(model: ChartModel, index: number, focused: number | null): boolean {
  if (focused === null || focused === index) return true;
  return model.series[index]?.pair === focused || model.series[focused]?.pair === index;
}

/** Style and layer changes that light `focused` and its paired reference; no data is resent. */
export function focusPatch(
  model: ChartModel,
  focused: number | null,
  state: RenderState,
): { series: Option[] } {
  const paint = paintOf(model, state);
  return {
    series: model.series.flatMap((s, i) => {
      const active = inFocus(model, i, focused);
      const color = state.ink.color(model, i, active);
      const z = seriesZ(s, i, focused !== null && active);
      const patches: Option[] = [{ id: seriesId(i), z, ...seriesStyle(model, i, color, paint) }];
      if (s.mark !== "line") return patches;
      const opacity = active ? 1 : 0;
      if (!isReference(s))
        patches.push({
          id: haloId(i),
          z: z - 1,
          lineStyle: {
            width: paint.ink.line.width + 3,
            color: paint.ink.tone(CHART_CHROME.surface),
            opacity,
          },
          itemStyle: { color: paint.ink.tone(CHART_CHROME.surface), opacity },
        });
      if (tailStart(model, s) !== undefined)
        patches.push({ id: tailId(i), z, ...tailStyle(color, paint) });
      return patches;
    }),
  };
}

/** A pinned readout holds the axis pointer still; nothing else of the chart changes. */
export function pinPatch(pinned: boolean): Option {
  return { tooltip: { triggerOn: pinned ? "none" : "mousemove|click" } };
}
