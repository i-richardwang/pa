import {
  validatePresentationIntent,
  validateVisualPreferences,
  stripVisualPreferences,
  PRESENTATION_LIMITS as limits,
  type Presentation,
  type QueryResult,
  type PresentationFallback,
} from "@pa/semantic";
import { ValidationError } from "../engine/errors.ts";
export function resultPresentation(
  result: QueryResult,
  view: Presentation,
  includeTotals: boolean,
): { presentation: Presentation; presentation_fallback?: PresentationFallback } {
  const measures = result.columns.filter((c) => c.role === "measure");
  const dimensions = result.columns
    .filter(
      (c) =>
        c.role === "dimension" && !c.label_for && (view.type === "table" || !c.locked_single_value),
    )
    .map((c) => c.key);
  const count = (key: string) => new Set(result.rows.map((row) => row[key])).size;
  const periods = result.metadata.buckets.length;
  const pool = {
    dimensions,
    measures: measures.map((c) => c.key),
    scales: Object.fromEntries(measures.map((c) => [c.key, c.format ?? "number"])),
    additive: Object.fromEntries(measures.map((c) => [c.key, !!c.additive])),
    hasTime: periods > 1,
  };
  const intent = stripVisualPreferences(view);
  function fallback(reason: string) {
    return {
      presentation: {
        type: "table",
        ...(intent.type === "table" && { columns: [] }),
      } satisfies Presentation,
      presentation_fallback: {
        requested: view.type,
        actual: "table",
        reason,
      } satisfies PresentationFallback,
    };
  }
  let normalized: ReturnType<typeof validatePresentationIntent>;
  try {
    normalized = validatePresentationIntent(intent, pool, { includeTotals });
  } catch (e) {
    const reason = e instanceof Error ? e.message : "展示设置无效";
    if (intent.type === "table") throw new ValidationError(reason);
    return fallback(reason);
  }
  let prefs: ReturnType<typeof validateVisualPreferences>;
  try {
    prefs = validateVisualPreferences(normalized, view.preferences);
  } catch (e) {
    throw new ValidationError(e instanceof Error ? e.message : "视觉偏好无效");
  }
  const selected = normalized.y?.length ?? measures.length;
  const series = normalized.groupBy
    ? count(normalized.groupBy)
    : selected + (normalized.y2?.length ?? 0);
  const categories = normalized.x ? count(normalized.x) : 0;
  if (normalized.type === "table") {
    const axes = normalized.columns ?? (periods > 1 ? ["time", "metrics"] : ["metrics"]);
    const leafCount = new Set(
      result.rows.flatMap((row) =>
        (axes.includes("metrics") ? measures : [undefined]).map((m) =>
          JSON.stringify(
            axes.map((k) => (k === "time" ? row.bucket_idx : k === "metrics" ? m?.key : row[k])),
          ),
        ),
      ),
    ).size;
    if (leafCount > limits.maxTableLeafColumns)
      return fallback("透视表列数超过可读范围，已切换为明细表。");
  }
  const totals = result.totals;
  if (
    (normalized.type === "kpi" &&
      (selected > limits.maxKpiMetrics ||
        !totals ||
        normalized.y?.some((k) => !totals.metrics.some((m) => m.column === k)))) ||
    (normalized.type === "line" && series > limits.maxLineSeries) ||
    (normalized.type === "pie" && (categories > limits.maxPieSlices || periods > 1)) ||
    (normalized.type === "bar" &&
      (periods > 1 ||
        categories >
          (normalized.y2?.length ? limits.maxVerticalCategories : limits.maxHorizontalCategories)))
  )
    return fallback("当前结果超出所选图型可呈现的范围，已切换为表格。");
  return {
    presentation: {
      ...normalized,
      ...(view.preferences && { preferences: prefs }),
    } satisfies Presentation,
    presentation_fallback: undefined,
  };
}
