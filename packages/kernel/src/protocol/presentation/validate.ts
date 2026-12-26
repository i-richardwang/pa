import { own, type OutputColumn } from "../types.ts";
import type { ResultProfile } from "./profile.ts";
import { buildSeriesPlot, recommendPlotForMeasures } from "./recommend.ts";
import {
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_MATRIX_COLUMNS,
  MAX_MULTI_MEASURES,
  MAX_VALUE_AXES,
  unitCount,
  type PlotSpec,
  type ResolvedPlot,
} from "./spec.ts";

export const PRESENTATION_ERROR_CODES = [
  "MEASURE_UNKNOWN",
  "MEASURE_NOT_NUMERIC",
  "DUPLICATE_MEASURE",
  "TOO_MANY_MEASURES",
  "TOO_MANY_AXES",
  "COMPARISON_SINGLE_MEASURE",
  "GROUPED_TREND_SINGLE_MEASURE",
  "DELTA_UNAVAILABLE",
  "RANK_UNSUPPORTED",
  "MATRIX_UNSUPPORTED",
  "SERIES_UNSUPPORTED",
] as const;
export type PresentationErrorCode = (typeof PRESENTATION_ERROR_CODES)[number];

export interface PlotValidationError {
  ok: false;
  code: PresentationErrorCode;
  message: string;
  suggestion: string;
  disposition: "retry_with_fix" | "ask_user";
}

export type PlotValidationResult = { ok: true; plot: ResolvedPlot } | PlotValidationError;

function fail(
  code: PresentationErrorCode,
  message: string,
  suggestion: string,
  disposition: "retry_with_fix" | "ask_user",
): PlotValidationError {
  return { ok: false, code, message, suggestion, disposition };
}

function checkMeasure(profile: ResultProfile, key: string): OutputColumn | PlotValidationError {
  const measureKeysHint = profile.numericMeasures.length
    ? profile.numericMeasures.map((m) => m.key).join("、")
    : "无";
  const col = own(profile.colByKey, key);
  if (!col) {
    return fail(
      "MEASURE_UNKNOWN",
      `结果中没有数值指标列「${key}」`,
      `请从当前结果的可绘图数值指标列中选择：${measureKeysHint}`,
      "retry_with_fix",
    );
  }
  if (col.role !== "measure" || col.scalar !== "number") {
    return fail(
      "MEASURE_NOT_NUMERIC",
      `列「${col.title}」（${col.key}）不是可绘图的数值指标列`,
      `请改用数值指标列：${measureKeysHint}`,
      "retry_with_fix",
    );
  }
  return col;
}

/**
 * Validates a `PlotSpec` against structural and capability hard boundaries of `profile`.
 * Any structurally valid `series` allows both `"bar"` and `"line"` marks regardless of axis order.
 */
export function validatePlot(profile: ResultProfile, plot: PlotSpec): PlotValidationResult {
  const measureKeysHint = profile.numericMeasures.length
    ? profile.numericMeasures.map((m) => m.key).join("、")
    : "无";

  if (plot.kind === "series") {
    if (plot.layers.length === 0) {
      return fail(
        "SERIES_UNSUPPORTED",
        "序列图至少需要指定 1 个数值指标",
        `请至少选择 1 个数值指标列：${measureKeysHint}`,
        "retry_with_fix",
      );
    }
    if (new Set(plot.layers.map((l) => l.measure)).size !== plot.layers.length) {
      return fail(
        "DUPLICATE_MEASURE",
        "同一指标不能在同一图表中重复指定",
        "请移除重复的图层指标",
        "retry_with_fix",
      );
    }
    const selectedCols: OutputColumn[] = [];
    for (const layer of plot.layers) {
      const checked = checkMeasure(profile, layer.measure);
      if ("ok" in checked) return checked;
      selectedCols.push(checked);
    }

    if (profile.isMultiClock) {
      if (profile.dimensions.length > 1) {
        return fail(
          "SERIES_UNSUPPORTED",
          `多时点且包含 ${profile.dimensions.length} 个分组维度的结果无法直接绘制序列图`,
          "请改用表格展示，或将分组维度缩减至 0 或 1 个",
          "retry_with_fix",
        );
      }
      if (!profile.uniqueTrend) {
        return fail(
          "SERIES_UNSUPPORTED",
          "当前结果存在重复的时点坐标，无法绘制趋势图",
          "请改用表格展示",
          "retry_with_fix",
        );
      }
      if (profile.dimensions.length === 1 && plot.layers.length > 1) {
        return fail(
          "GROUPED_TREND_SINGLE_MEASURE",
          `分组趋势图一次只能展示 1 个指标，当前请求了 ${plot.layers.length} 个`,
          "请向用户确认要保留的 1 个指标，或取消分组后再叠加多个指标，或改用表格展示",
          "ask_user",
        );
      }
    } else {
      if (profile.dimensions.length === 0) {
        return fail(
          "SERIES_UNSUPPORTED",
          "单时点且无分组维度的结果无法绘制序列图",
          "请改用指标卡（kpi）或表格（table），或增加分组维度或观察时点",
          "retry_with_fix",
        );
      }
      if (profile.rowCount > 0 && !profile.uniqueCategories) {
        return fail(
          "SERIES_UNSUPPORTED",
          "当前结果存在重复的分组类目，无法绘制序列图",
          "请改用表格展示",
          "retry_with_fix",
        );
      }
    }

    if (profile.deltaCapable && plot.layers.length > 1) {
      return fail(
        "COMPARISON_SINGLE_MEASURE",
        `对比模式下图表一次只能展示 1 个指标，当前请求了 ${plot.layers.length} 个`,
        "请向用户确认对比图要保留的 1 个指标，或改用表格查看全部对比指标",
        "ask_user",
      );
    }
    if (plot.layers.length > MAX_MULTI_MEASURES) {
      return fail(
        "TOO_MANY_MEASURES",
        `同一张图表最多叠加 ${MAX_MULTI_MEASURES} 个指标，当前请求了 ${plot.layers.length} 个`,
        `请向用户确认要保留的最多 ${MAX_MULTI_MEASURES} 个指标，或改用表格展示全部指标`,
        "ask_user",
      );
    }
    const axesNeeded = unitCount(selectedCols);
    if (axesNeeded > MAX_VALUE_AXES) {
      return fail(
        "TOO_MANY_AXES",
        `所选指标包含 ${axesNeeded} 种不兼容的量纲或单位，超过图表最多 ${MAX_VALUE_AXES} 条数值轴的上限`,
        `请向用户确认保留不超过 ${MAX_VALUE_AXES} 种量纲的指标，或改用表格展示`,
        "ask_user",
      );
    }

    return { ok: true, plot: buildSeriesPlot(profile, plot.layers, selectedCols) };
  }

  if (plot.kind === "rank") {
    const checked = checkMeasure(profile, plot.measure);
    if ("ok" in checked) return checked;
    if (!profile.supportsRank) {
      return fail(
        "RANK_UNSUPPORTED",
        profile.isMultiClock
          ? "多时点结果不支持排行条"
          : profile.dimensions.length === 0
            ? "无分组维度的结果不支持排行条"
            : "当前结果存在重复的分组类目，不支持排行条",
        profile.isMultiClock ? '请改用 kind: "series" 绘制趋势图' : "请改用表格或指标卡展示",
        "retry_with_fix",
      );
    }
    const value = plot.value ?? "current";
    if (
      value === "delta" &&
      (!profile.deltaCapable || !profile.deltaPairedKeys.has(plot.measure))
    ) {
      return fail(
        "DELTA_UNAVAILABLE",
        profile.deltaCapable
          ? `指标「${checked.title}」在对照中未配对，无法绘制差值排行`
          : "当前结果没有可比对照，无法绘制差值排行",
        '请将 value 改为 "current"（或省略）展示当前值，或先发起可比对照',
        "retry_with_fix",
      );
    }
    return { ok: true, plot: { kind: "rank", measure: plot.measure, value } };
  }

  const checked = checkMeasure(profile, plot.measure);
  if ("ok" in checked) return checked;
  if (!profile.supportsMatrix) {
    return fail(
      "MATRIX_UNSUPPORTED",
      profile.isMultiClock
        ? "多时点结果不支持透视矩阵"
        : profile.dimensions.length !== 2
          ? `透视矩阵要求恰好 2 个分组维度，当前有 ${profile.dimensions.length} 个`
          : `当前二维分组为嵌套关系、存在重复单元格或列数不在 2–${MAX_MATRIX_COLUMNS} 范围内，不构成交叉透视矩阵`,
      '请改用 kind: "rank"、kind: "series" 或表格展示',
      "retry_with_fix",
    );
  }
  return { ok: true, plot: { kind: "matrix", measure: plot.measure } };
}

/**
 * Single authoritative validation for bare `{ default_view: "chart" }` (no explicit `plot`).
 * Shared by protocol `resolvePresentation` and save target planning so snapshot/rebind decisions
 * can never disagree with actual protocol replay.
 */
export function validateBareChart(profile: ResultProfile): PlotValidationResult {
  const measureKeysHint = profile.numericMeasures.length
    ? profile.numericMeasures.map((m) => m.key).join("、")
    : "无";
  if (
    profile.allMeasures.length === 0 ||
    profile.numericMeasures.length !== profile.allMeasures.length
  ) {
    return fail(
      "MEASURE_NOT_NUMERIC",
      "结果包含非数值指标列，无法在未指定图层时直接成图",
      `请使用 plot 指定要绘制的数值指标列（${measureKeysHint}），或改用表格`,
      "retry_with_fix",
    );
  }
  const keys = profile.numericMeasures.map((m) => m.key);
  const targetSpec: PlotSpec =
    keys.length === 1
      ? (recommendPlotForMeasures(profile, keys) ?? {
          kind: "series",
          layers: [{ measure: keys[0]! }],
        })
      : { kind: "series", layers: keys.map((measure) => ({ measure })) };
  const validated = validatePlot(profile, targetSpec);
  if (!validated.ok) return validated;
  if (keys.length > 1 && !profile.isMultiClock && profile.rowCount > MAX_GROUPED_BAR_CATEGORIES) {
    return fail(
      "SERIES_UNSUPPORTED",
      `当前结果包含 ${profile.rowCount} 个分组，超过自动合并多指标柱图最多 ${MAX_GROUPED_BAR_CATEGORIES} 项的上限`,
      `请用 plot 指定要绘制的指标（可选：${measureKeysHint}），或改用表格`,
      "ask_user",
    );
  }
  return validated;
}
