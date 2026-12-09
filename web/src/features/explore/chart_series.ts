import { seriesColorAt } from "@pa/result-view";
import {
  assignChannels,
  barOrientationLockedReason,
  type ChartPreferences,
  chartLayout,
  isVerticalBarChart,
  type SeriesPreferences,
  splitCandidates,
} from "@pa/semantic";
import type { PresentationModel } from "./use_presentation_model";

type Channels = ReturnType<typeof assignChannels>;

// 图表通道与系列状态：指标显示、主次轴、系列样式与方向锁定，表格返回 null。
export function chartSeriesModel(model: PresentationModel) {
  const { presentation, pool, capabilities, updatePresentation } = model;
  if (presentation.type === "table") return null;
  const type = presentation.type;
  const styled = type === "line" || type === "bar" ? presentation : null;
  const prefs: ChartPreferences = styled?.preferences ?? {};
  const updatePrefs = (patch: ChartPreferences) => {
    if (styled) updatePresentation({ ...styled, preferences: { ...prefs, ...patch } });
  };
  const chart = capabilities?.chart ?? null;
  const cartesian = chart?.type === "line" || chart?.type === "bar" ? chart : null;
  const channels = chart?.channels ?? assignChannels(type, pool, presentation);
  const cartesianType = styled?.type ?? null;
  const { timeAxis, singleMeasure, canStyleSeries } = chart ?? chartLayout(type, pool);
  const currentY = channels?.y ?? [];
  const currentY2 = channels?.y2 ?? [];
  const activeMeasures = [...currentY, ...currentY2];
  const activeIntent = { ...presentation, ...channels };
  const direction: "horizontal" | "vertical" =
    (cartesian?.vertical ?? isVerticalBarChart(activeIntent, prefs, pool.timeShape))
      ? "vertical"
      : "horizontal";
  const orientationLockedReason =
    cartesian?.orientationLockedReason ??
    barOrientationLockedReason(activeIntent, prefs, pool.timeShape);

  const assignAxes = (y: string[], y2: string[]): Channels | null =>
    y.length ? assignChannels(type, pool, { ...presentation, y, y2 }) : null;

  const toggledChannels = (key: string): Channels | null => {
    if (singleMeasure) return assignAxes([key], []);
    if (currentY.includes(key)) {
      const left = currentY.filter((item) => item !== key);
      return left.length ? assignAxes(left, currentY2) : assignAxes(currentY2, []);
    }
    if (currentY2.includes(key))
      return assignAxes(
        currentY,
        currentY2.filter((item) => item !== key),
      );
    return (
      assignAxes([...currentY, key], currentY2) ??
      (canStyleSeries ? assignAxes(currentY, [...currentY2, key]) : null)
    );
  };

  const selectChannels = (next: Channels | null) => {
    if (!next) return;
    updatePresentation(
      styled ? { ...styled, y: next.y, y2: next.y2 } : { ...presentation, y: next.y },
    );
  };

  const setSeriesPref = (key: string, patch: SeriesPreferences) =>
    updatePrefs({ series: { ...prefs.series, [key]: { ...prefs.series?.[key], ...patch } } });

  const measure = (key: string) => {
    const onY2 = currentY2.includes(key);
    const checked = currentY.includes(key) || onY2;
    const next = toggledChannels(key);
    const disabledReason = next
      ? undefined
      : checked
        ? "至少保留 1 个显示指标"
        : type === "pie"
          ? "饼图仅支持可加总的数量类指标"
          : "双轴最多同时展示 2 种不同单位的指标";
    const style = prefs.series?.[key] ?? {};
    const canMove = canStyleSeries && checked && (onY2 || currentY.length > 1);
    const moved = !canMove
      ? null
      : onY2
        ? assignAxes(
            [...currentY, key],
            currentY2.filter((item) => item !== key),
          )
        : assignAxes(
            currentY.filter((item) => item !== key),
            [...currentY2, key],
          );
    return {
      checked,
      onY2,
      next,
      disabledReason,
      style,
      color: style.color?.toLowerCase() ?? seriesColorAt(activeMeasures.indexOf(key)),
      canMove,
      moved,
    };
  };

  return {
    view: presentation,
    type,
    chart,
    cartesian,
    cartesianType,
    channels,
    timeAxis,
    singleMeasure,
    canStyleSeries,
    currentY,
    direction,
    orientationLockedReason,
    splitOptions: cartesianType ? splitCandidates(cartesianType, pool) : [],
    canSelectCategoryX:
      !timeAxis && (type === "bar" || type === "pie") && pool.dimensions.length > 0,
    selectChannels,
    setSeriesPref,
    valueLabels: prefs.value_labels,
    setValueLabels: (value_labels: ChartPreferences["value_labels"]) =>
      updatePrefs({ value_labels }),
    measure,
  };
}

export type ChartSeriesModel = NonNullable<ReturnType<typeof chartSeriesModel>>;
