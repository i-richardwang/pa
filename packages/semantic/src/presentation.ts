import { z } from "zod";
import { id } from "./primitives.ts";
export const chartType = z.enum(["table", "kpi", "line", "bar", "pie"]);
export type PresentationType = z.infer<typeof chartType>;
export const presentationIntent = z.strictObject({
  type: chartType,
  x: id.optional(),
  y: z.array(id).optional(),
  y2: z.array(id).optional(),
  groupBy: id.optional(),
  stack: z.boolean().optional(),
  columns: z.array(id).optional(),
});
const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .toLowerCase();
const seriesPreferences = z.strictObject({
  color: hexColor.optional(),
  form: z.enum(["line", "bar"]).optional(),
});

export type SeriesPreferences = z.infer<typeof seriesPreferences>;

export const shadingPaletteNames = ["traffic_lights", "red_blue", "viridis", "magma"] as const;

export const tableShadingPreferences = z.strictObject({
  palette: z.union([hexColor, z.enum(shadingPaletteNames)]),
  flipped: z.boolean().optional(),
  thresholds: z
    .strictObject({
      min: z.number().optional(),
      mid: z.number().optional(),
      max: z.number().optional(),
    })
    .superRefine((thresholds, context) => {
      if (
        thresholds.min !== undefined &&
        thresholds.max !== undefined &&
        thresholds.min > thresholds.max
      ) {
        context.addIssue({ code: "custom", message: "色阶下限不能大于上限" });
      }
      if (
        thresholds.mid !== undefined &&
        ((thresholds.min !== undefined && thresholds.mid < thresholds.min) ||
          (thresholds.max !== undefined && thresholds.mid > thresholds.max))
      ) {
        context.addIssue({ code: "custom", message: "色阶中点必须位于上下限之间" });
      }
    })
    .optional(),
  values: z.boolean().optional(),
});

export type TableShadingPreferences = z.infer<typeof tableShadingPreferences>;

const visualPreferences = z.strictObject({
  series: z.record(id, seriesPreferences).optional(),
  value_labels: z.enum(["main", "all"]).optional(),
  table_shading: tableShadingPreferences.optional(),
});

export type VisualPreferences = z.infer<typeof visualPreferences>;
export type ViewPreferences = VisualPreferences;

export function normalizeVisualPreferences(value: unknown): ViewPreferences {
  const parsed = visualPreferences.safeParse(value === undefined ? {} : value);
  if (!parsed.success) {
    throw new Error(
      `视觉偏好无效：${parsed.error.issues.map((issue) => issue.message).join("；")}`,
    );
  }
  const series = parsed.data.series
    ? Object.fromEntries(
        Object.entries(parsed.data.series)
          .filter(([, preferences]) => Object.keys(preferences).length > 0)
          .sort(([left], [right]) => left.localeCompare(right)),
      )
    : undefined;
  return {
    ...(series && Object.keys(series).length ? { series } : {}),
    ...(parsed.data.value_labels ? { value_labels: parsed.data.value_labels } : {}),
    ...(parsed.data.table_shading ? { table_shading: parsed.data.table_shading } : {}),
  };
}

export function validateVisualPreferences(
  intent: PresentationIntent,
  value: unknown,
): ViewPreferences {
  const preferences = normalizeVisualPreferences(value);
  const hasSeries = preferences.series !== undefined;
  if (intent.type === "table") {
    if (hasSeries || preferences.value_labels !== undefined) {
      throw new Error("表格视觉偏好不接受系列样式或数值标签");
    }
    return preferences;
  }
  if (preferences.table_shading !== undefined) {
    throw new Error("热力着色只支持 table 图型");
  }
  if (intent.type === "kpi" || intent.type === "pie") {
    if (hasSeries || preferences.value_labels !== undefined) {
      throw new Error(`${intent.type} 图不支持系列设置`);
    }
    return preferences;
  }
  if (intent.groupBy && hasSeries) {
    throw new Error("使用拆分维度时系列由分类值生成，不能为指标单独设置系列样式");
  }
  if (intent.groupBy && preferences.value_labels === "main") {
    throw new Error("使用拆分维度时没有主系列；数值标签请改为 all 或去掉");
  }
  return preferences;
}
export const presentation = presentationIntent.extend({
  preferences: visualPreferences.optional(),
});
export type Presentation = z.infer<typeof presentation>;

export type PresentationIntent = z.infer<typeof presentationIntent>;
export function stripVisualPreferences({
  preferences: _,
  ...intent
}: Presentation): PresentationIntent {
  return intent;
}

export type ChannelForm = Exclude<PresentationType, "table">;

type ChannelSpec = {
  axis: "none" | "time" | "dimension";
  split: 0 | 1;
  scales: 1 | 2;
  singleValue?: true;
};

const CHART_CHANNELS: Record<ChannelForm, ChannelSpec> = {
  kpi: { axis: "none", split: 0, scales: 1 },
  line: { axis: "time", split: 1, scales: 2 },
  bar: { axis: "dimension", split: 1, scales: 2 },
  pie: { axis: "dimension", split: 0, scales: 1, singleValue: true },
};

export type ChannelPool = {
  dimensions: string[];
  measures: string[];
  scales?: Record<string, string>;
  additive?: Record<string, boolean>;
  hasTime?: boolean;
};

type ChannelAssignment = { x?: string; y: string[]; y2?: string[]; groupBy?: string };

type ChannelPreferences = Omit<Presentation, "type" | "preferences">;

const scalesOf = (series: string[], scaleOf: (measure: string) => string): string[] => [
  ...new Set(series.map(scaleOf)),
];

function splitScales(
  series: string[],
  scaleOf: (measure: string) => string,
  preferredY2?: string[],
): { y: string[]; y2?: string[] } | null {
  const scales = scalesOf(series, scaleOf);
  if (scales.length > 2) return null;
  if (preferredY2?.length) {
    const y2 = series.filter((measure) => preferredY2.includes(measure));
    const y = series.filter((measure) => !y2.includes(measure));
    if (y.length && scalesOf(y, scaleOf).length <= 1 && scalesOf(y2, scaleOf).length <= 1) {
      return y2.length ? { y, y2 } : { y };
    }
  }
  if (scales.length < 2) return { y: series };
  const left = scales.includes("number") ? "number" : scales[0];
  return {
    y: series.filter((measure) => scaleOf(measure) === left),
    y2: series.filter((measure) => scaleOf(measure) !== left),
  };
}

// 所有维度必须全部映射到通道：多余维度会导致同一坐标对应多行，而呈现层不做聚合。
export function assignChannels(
  type: ChannelForm,
  pool: ChannelPool,
  preferences: ChannelPreferences = {},
): ChannelAssignment | null {
  const spec = CHART_CHANNELS[type];
  if (!pool.measures.length || (type === "line" && pool.hasTime === false)) return null;
  if (preferences.groupBy && (!spec.split || !pool.dimensions.includes(preferences.groupBy)))
    return null;
  if (
    preferences.x &&
    (spec.axis !== "dimension" ||
      !pool.dimensions.includes(preferences.x) ||
      preferences.groupBy === preferences.x)
  )
    return null;
  const specified = [...(preferences.y ?? []), ...(preferences.y2 ?? [])];
  if (
    specified.some((k) => !pool.measures.includes(k)) ||
    new Set(specified).size !== specified.length ||
    (preferences.y2?.length && !preferences.y?.length)
  )
    return null;
  if (preferences.y2?.length && (spec.scales !== 2 || preferences.groupBy)) return null;

  const free = [...pool.dimensions];
  const take = (name: string | undefined): string | undefined => {
    const index = name === undefined ? -1 : free.indexOf(name);
    return index < 0 ? undefined : free.splice(index, 1)[0];
  };
  const groupBy = spec.split ? take(preferences.groupBy) : undefined;
  const x = spec.axis === "dimension" ? (take(preferences.x) ?? take(free[0])) : undefined;
  if (spec.axis === "dimension" && x === undefined) return null;
  const split = groupBy ?? (spec.split ? take(free[0]) : undefined);
  if (free.length) return null;

  const chosenY = preferences.y ?? [];
  const chosenY2 = preferences.y2 ?? [];
  const eligible = spec.singleValue
    ? pool.measures.filter((k) => pool.additive?.[k])
    : pool.measures;
  const series = chosenY.length
    ? [...chosenY, ...chosenY2]
    : split || spec.singleValue
      ? eligible.slice(0, 1)
      : eligible;
  if (!series.length) return null;
  if ((split || spec.singleValue) && (series.length !== 1 || chosenY2.length)) return null;
  if (spec.singleValue && !pool.additive?.[series[0]]) return null;
  const scale = (key: string) => {
    const unit = pool.scales?.[key] ?? "number";
    return ["integer", "decimal"].includes(unit) ? "number" : unit;
  };
  if (
    spec.scales === 2 &&
    (scalesOf(chosenY, scale).length > 1 || scalesOf(chosenY2, scale).length > 1)
  )
    return null;
  const sides =
    split !== undefined || spec.singleValue
      ? { y: series.slice(0, 1) }
      : spec.scales === 2
        ? splitScales(series, scale, preferences.y2)
        : { y: series };
  if (!sides) return null;
  return {
    ...(x !== undefined ? { x } : {}),
    ...sides,
    ...(split !== undefined ? { groupBy: split } : {}),
  };
}

export function splitCandidates(type: ChannelForm, pool: ChannelPool): string[] {
  return pool.dimensions.filter(
    (dimension) => assignChannels(type, pool, { groupBy: dimension })?.groupBy === dimension,
  );
}

export const PRESENTATION_LIMITS = {
  maxLineSeries: 5,
  maxPieSlices: 12,
  maxVerticalCategories: 30,
  maxHorizontalCategories: 50,
  maxKpiMetrics: 8,
  maxTableLeafColumns: 240,
} as const;
export function availableChartTypes(pool: ChannelPool): PresentationType[] {
  return chartType.options.filter(
    (type) => type === "table" || assignChannels(type, pool) !== null,
  );
}
export function validatePresentationIntent(
  input: PresentationIntent,
  pool: ChannelPool,
  options: { includeTotals?: boolean; hasTime?: boolean } = {},
): PresentationIntent {
  const intent = presentationIntent.parse(input);
  if (intent.stack !== undefined && intent.type !== "bar") throw new Error("只有柱状图支持堆叠");
  if (intent.type === "table") {
    if (intent.x || intent.y || intent.y2 || intent.groupBy) throw new Error("表格只接受列轴设置");
    if (intent.columns) {
      const axes = intent.columns.filter(
        (k) => k !== "time" || (options.hasTime ?? pool.hasTime ?? true),
      );
      if (new Set(axes).size !== axes.length) throw new Error("表格列轴不能重复");
      for (const k of axes)
        if (
          k !== "metrics" &&
          k !== "time" &&
          (options.includeTotals || !pool.dimensions.includes(k))
        )
          throw new Error("列轴必须是可用维度，包含合计时仅支持期间和指标");
      return { ...intent, columns: axes };
    }
    return intent;
  }
  if (intent.columns) throw new Error("只有表格支持列轴设置");
  const channels = assignChannels(intent.type, pool, intent);
  if (!channels) throw new Error("当前维度、指标或单位与所选图型不匹配");
  return { ...intent, ...channels };
}
export function buildStructureTitle({
  columns,
  dimensions,
  hasTime,
}: {
  columns: readonly {
    title: string;
    key?: string;
    role?: string;
    metric?: string;
    provenance?: { kind: string };
  }[];
  dimensions: readonly string[];
  hasTime: boolean | string;
}): string {
  const primary = columns.filter((c) => c.provenance?.kind === "metric").map((c) => c.metric);
  const metrics = columns
    .filter(
      (c) =>
        (!c.role || c.role === "measure") &&
        !(c.provenance?.kind === "percent_of_total" && primary.includes(c.metric)),
    )
    .map((c) => c.title);
  const dims = dimensions.map((k) => columns.find((c) => c.key === k)?.title ?? k);
  if (!metrics.length) return dims.join("、");
  return [
    metrics.slice(0, 3).join("、") + (metrics.length > 3 ? " 等" : ""),
    dims.length && `按${dims.join(" × ")}`,
    hasTime && (typeof hasTime === "string" ? hasTime : "月度趋势"),
  ]
    .filter(Boolean)
    .join(" · ");
}
