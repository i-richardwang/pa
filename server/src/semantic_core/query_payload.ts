import { z } from "zod";
import { basisPeriod, METRIC_VALUE_BASIS_INPUT } from "./metric_value_basis.js";

export const COLUMN_FORMATS = ["number", "percent", "percentage_point"] as const;
export const COLUMN_FORMAT_SCHEMA = z.enum(COLUMN_FORMATS);
export type ColumnFormat = z.infer<typeof COLUMN_FORMAT_SCHEMA>;
export const COLUMN_DECIMALS_SCHEMA = z.int().min(0).max(4);

export const COLUMN_ROLE_SCHEMA = z.enum(["measure", "dimension", "time"]);

export const CELL_SCHEMA = z.union([z.string(), z.number(), z.null()]);
const ROW_SCHEMA = z.array(CELL_SCHEMA);
const QUERY_NOTE_SCHEMA = z.strictObject({
  member: z.string().describe("结果列 id；非列级说明用 notice: 前缀"),
  title: z.string(),
  text: z.string(),
});
const STRUCTURE_SHARE_SCHEMA = z.strictObject({
  measure: z.string(),
  numerator: z.string(),
});
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const RESULT_TIME_BUCKET_SCHEMA = z.strictObject({
  key: z.strictObject({ year: z.int(), month: z.int().min(1).max(12).optional() }).nullable(),
  from: z.string().regex(MONTH),
  to: z.string().regex(MONTH),
});
const RESULT_TIME_COORDINATE_SCHEMA = z.strictObject({
  role: z.enum(["primary", "comparison"]),
  from: z.string().regex(MONTH),
  to: z.string().regex(MONTH),
});
const RESULT_TIME_SCHEMA = z
  .strictObject({
    grain: z.enum(["total", "year", "month"]),
    coordinates: z.array(RESULT_TIME_COORDINATE_SCHEMA).min(1).describe("首项为主期，其余为对比期"),
    buckets: z.array(RESULT_TIME_BUCKET_SCHEMA).min(1),
  })
  .superRefine((time, context) => {
    if (
      time.coordinates[0]?.role !== "primary" ||
      time.coordinates.slice(1).some((coordinate) => coordinate.role !== "comparison")
    ) {
      context.addIssue({
        code: "custom",
        path: ["coordinates"],
        message: "第一项必须是主期间，其余项必须是对比期间",
      });
    }
    time.coordinates.forEach((coordinate, index) => {
      if (coordinate.from > coordinate.to) {
        context.addIssue({
          code: "custom",
          path: ["coordinates", index],
          message: "已解析期间的起点不能晚于终点",
        });
      }
    });
  });
const TOP_N_SELECTION_SCOPE_SCHEMA = z
  .strictObject({
    type: z.literal("top_n"),
    grain: z.array(z.string()).min(1),
    by: z.string(),
    window: z
      .enum(["anchor", "all"])
      .describe("anchor 按主期末桶数值排名；all 按名称跨全部时间桶排序"),
    direction: z.enum(["asc", "desc"]),
    requested_count: z.int().positive(),
    selected_count: z.int().nonnegative(),
    has_more_groups: z.boolean(),
  })
  .superRefine((scope, context) => {
    if (scope.selected_count > scope.requested_count) {
      context.addIssue({
        code: "custom",
        path: ["selected_count"],
        message: "实际选中分组数不能超过请求的 Top-N 数量",
      });
    }
  });
const SUMMARY_BLOCK_SCHEMA = z.strictObject({
  kind: z.literal("grand_total"),
  label: z.string().min(1),
  scope: z.enum(["filtered_set", "selected_groups"]),
  rows: z.array(ROW_SCHEMA).min(1),
});
const TOTAL_PERIOD_SCHEMA = z.strictObject({
  from: z.string().regex(MONTH),
  to: z.string().regex(MONTH),
  value: z.number().nullable(),
  degraded: z.literal(true).optional().describe("按月指标在跨月查询中退化为终点月值"),
});
const TOTALS_BLOCK_SCHEMA = z.strictObject({
  metrics: z
    .array(
      z.strictObject({
        column: z.string().min(1),
        periods: z.array(TOTAL_PERIOD_SCHEMA).min(1).describe("与 time.coordinates 等长同序"),
      }),
    )
    .min(1),
});
// 用数组按序传输，避免展示标题重复时互相覆盖。
const PUBLIC_TIME_SOURCE_SCHEMA = z.strictObject({
  title: z.string(),
  actual_through: z.string(),
  available_through: z.string(),
  plan_through: z.string().optional(),
});
export const PUBLIC_TIME_CONTEXT_SCHEMA = z.array(PUBLIC_TIME_SOURCE_SCHEMA);
const EXPORT_LINK_SCHEMA = z.strictObject({
  url: z.string(),
  expires_at: z.string(),
});

const OUTPUT_CAPABILITIES_SCHEMA = z.strictObject({
  export: EXPORT_LINK_SCHEMA.optional(),
});

const OUTPUT_PROVENANCE_SCHEMA = z.strictObject({
  sources: z.array(z.strictObject({ title: z.string() })).min(1),
  join_keys: z.array(z.strictObject({ id: z.string(), title: z.string() })),
  formula: z.string().min(1),
});

const PERIOD_SCHEMA = z.strictObject({
  from: z.string().regex(MONTH),
  to: z.string().regex(MONTH),
});
export const OBSERVATION_OCCURRENCE_SCHEMA = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(120)
    .refine((id) => id === id.trim()),
  date: z.iso.date(),
  title: z.string().optional(),
});

export const OBSERVATION_PERIOD_SCHEMA = z.strictObject({
  columns: z.array(z.string()).min(1).optional(),
  requested: PERIOD_SCHEMA.optional(),
  requested_date: z.iso.date().optional(),
  requested_id: z.string().optional(),
  status: z
    .enum(["observed", "no_release", "not_observed"])
    .describe(
      "observed=所选期次或期间内有投放；no_release=期间内无新投放，取 occurrence 最近一期；not_observed=无可见期次",
    ),
  occurrence: OBSERVATION_OCCURRENCE_SCHEMA.optional(),
});

const COMPOSITION_PERIOD_SCHEMA = z.strictObject({
  metric_id: z.string(),
  requested: PERIOD_SCHEMA.optional(),
  actual: PERIOD_SCHEMA.optional(),
  observation: OBSERVATION_PERIOD_SCHEMA.optional(),
  status: z.enum(["available", "unsupported_grain"]),
});

export const VIEW_BLOCK_SCHEMA = z
  .strictObject({
    id: z.string().min(1),
    view_title: z.string().optional(),
    provenance: OUTPUT_PROVENANCE_SCHEMA.optional(),
    columns: z.array(z.string()),
    column_periods: z.record(z.string(), COMPOSITION_PERIOD_SCHEMA).optional(),
    observations: z.array(OBSERVATION_PERIOD_SCHEMA).optional(),
    observation_axis: z
      .strictObject({
        id_column: z.string(),
        date_column: z.string(),
      })
      .optional(),
    column_formats: z
      .record(z.string(), COLUMN_FORMAT_SCHEMA)
      .optional()
      .describe("percent 与 percentage_point 原始值为 0–1"),
    column_decimals: z.record(z.string(), COLUMN_DECIMALS_SCHEMA).optional(),
    column_roles: z.record(z.string(), COLUMN_ROLE_SCHEMA),
    column_time_basis: z
      .record(z.string(), METRIC_VALUE_BASIS_INPUT)
      .optional()
      .describe("各指标列求值基准，与 time.buckets 共同确定单元格及 totals 覆盖期间"),
    structure_shares: z.array(STRUCTURE_SHARE_SCHEMA).min(1).optional(),
    rows: z.array(ROW_SCHEMA).describe("数据行；触及上限时可能为头部样本"),
    summary: SUMMARY_BLOCK_SCHEMA.optional().describe("模型重算的总计行，不参与排序、截断与下钻"),
    totals: TOTALS_BLOCK_SCHEMA.optional().describe("各指标在每个时间坐标上的整段合计"),
    row_count: z.int().nonnegative(),
    has_more: z.boolean().optional(),
    truncated: z.string().optional(),
    sampled: z.string().optional(),
    selection_scope: TOP_N_SELECTION_SCOPE_SCHEMA.optional(),
    time: RESULT_TIME_SCHEMA.optional(),
    query_notes: z.array(QUERY_NOTE_SCHEMA),
    display_notes: z.array(QUERY_NOTE_SCHEMA).optional(),
  })
  .superRefine((view, ctx) => {
    if (!view.provenance && !view.time && !view.column_periods && !view.observations) {
      ctx.addIssue({
        code: "custom",
        path: ["time"],
        message: "直查结果必须声明业务时间轴",
      });
    }
    if (view.provenance && view.time) {
      ctx.addIssue({
        code: "custom",
        path: ["time"],
        message: "派生结果没有单一业务时间轴",
      });
    }
    if (view.observation_axis) {
      const { id_column, date_column } = view.observation_axis;
      if (
        view.time ||
        id_column === date_column ||
        view.column_roles[id_column] !== "dimension" ||
        view.column_roles[date_column] !== "dimension"
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["observation_axis"],
          message: "期次轴必须使用独立的期次编码与日期结果列",
        });
      }
    }
    if (view.time) {
      const { grain, buckets } = view.time;
      const keyOf = (bucket: (typeof buckets)[number]) => JSON.stringify(bucket.key);
      if (new Set(buckets.map(keyOf)).size !== buckets.length) {
        ctx.addIssue({
          code: "custom",
          path: ["time", "buckets"],
          message: "业务时间桶行键必须唯一",
        });
      }
      if (grain === "total" && (buckets.length !== 1 || buckets[0].key !== null)) {
        ctx.addIssue({
          code: "custom",
          path: ["time", "buckets"],
          message: "合计结果必须且只能有一个无行键业务桶",
        });
      }
      buckets.forEach((bucket, index) => {
        if (bucket.from > bucket.to) {
          ctx.addIssue({
            code: "custom",
            path: ["time", "buckets", index],
            message: "业务时间桶起点不能晚于终点",
          });
        }
        const expectedYear = Number(bucket.to.slice(0, 4));
        const expectedMonth = Number(bucket.to.slice(5, 7));
        const validKey =
          grain === "total"
            ? bucket.key === null
            : grain === "year"
              ? bucket.key?.year === expectedYear && bucket.key.month === undefined
              : bucket.key?.year === expectedYear && bucket.key.month === expectedMonth;
        if (!validKey) {
          ctx.addIssue({
            code: "custom",
            path: ["time", "buckets", index, "key"],
            message: "业务时间桶行键必须与结果粒度及终点月份一致",
          });
        }
      });
      const expectedTimeColumns =
        grain === "total" ? [] : grain === "year" ? ["year"] : ["year", "month"];
      const declaredTimeColumns = view.columns.filter(
        (column) => view.column_roles[column] === "time",
      );
      if (
        declaredTimeColumns.length !== expectedTimeColumns.length ||
        expectedTimeColumns.some((column) => !declaredTimeColumns.includes(column))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["column_roles"],
          message: "结果时间列及其角色必须与业务时间粒度完整一致",
        });
      }
      if (grain !== "total") {
        const yearIndex = view.columns.indexOf("year");
        const monthIndex = view.columns.indexOf("month");
        const validateRows = (rows: typeof view.rows, path: "rows" | "summary") => {
          rows.forEach((row, index) => {
            const year = Number(row[yearIndex]);
            const month = Number(row[monthIndex]);
            const matches = buckets.filter(
              (bucket) =>
                bucket.key?.year === year &&
                (grain === "year" ? bucket.key.month === undefined : bucket.key.month === month),
            );
            if (matches.length !== 1) {
              ctx.addIssue({
                code: "custom",
                path: [path, index],
                message: "结果行必须匹配唯一业务时间桶",
              });
            }
          });
        };
        validateRows(view.rows, "rows");
        if (view.summary) validateRows(view.summary.rows, "summary");
      }
    }
    const measureColumns = view.columns.filter((column) => view.column_roles[column] === "measure");
    const declaredBasis = view.column_time_basis ?? {};
    for (const column of Object.keys(declaredBasis)) {
      if (!measureColumns.includes(column)) {
        ctx.addIssue({
          code: "custom",
          path: ["column_time_basis", column],
          message: "求值基准只能声明在本结果的指标列上",
        });
      }
    }
    if (view.time) {
      for (const column of measureColumns) {
        if (!(column in declaredBasis)) {
          ctx.addIssue({
            code: "custom",
            path: ["column_time_basis", column],
            message: "直查结果的每个指标列都必须声明求值基准",
          });
        }
      }
    }
    if (view.totals) {
      const coordinates = view.time?.coordinates;
      if (!coordinates) {
        ctx.addIssue({
          code: "custom",
          path: ["totals"],
          message: "整段合计必须与业务时间轴一起返回",
        });
      }
      const seen = new Set<string>();
      view.totals.metrics.forEach((metric, index) => {
        if (view.column_roles[metric.column] !== "measure") {
          ctx.addIssue({
            code: "custom",
            path: ["totals", "metrics", index, "column"],
            message: "整段合计只能针对本结果的指标列",
          });
        }
        if (seen.has(metric.column)) {
          ctx.addIssue({
            code: "custom",
            path: ["totals", "metrics", index, "column"],
            message: "同一指标列不能有多份整段合计",
          });
        }
        seen.add(metric.column);
        if (!coordinates) return;
        if (metric.periods.length !== coordinates.length) {
          ctx.addIssue({
            code: "custom",
            path: ["totals", "metrics", index, "periods"],
            message: "整段合计的期间必须与主期间、对比期间一一对应",
          });
          return;
        }
        const basis = declaredBasis[metric.column];
        if (!basis) return;
        metric.periods.forEach((period, periodIndex) => {
          const coordinate = coordinates[periodIndex];
          const expected = basisPeriod(basis, coordinate, period.degraded === true);
          if (period.from !== expected.from || period.to !== expected.to) {
            ctx.addIssue({
              code: "custom",
              path: ["totals", "metrics", index, "periods", periodIndex],
              message: `整段合计的期间必须与求值基准一致：${basis} 在 ${coordinate.from}~${coordinate.to} 上应为 ${expected.from}~${expected.to}`,
            });
          }
        });
      });
    }
    view.rows.forEach((row, index) => {
      if (row.length !== view.columns.length) {
        ctx.addIssue({
          code: "custom",
          path: ["rows", index],
          message: "数据行宽度必须与 columns 一致",
        });
      }
    });
    view.summary?.rows.forEach((row, index) => {
      if (row.length !== view.columns.length) {
        ctx.addIssue({
          code: "custom",
          path: ["summary", "rows", index],
          message: "总体行宽度必须与 columns 一致",
        });
      }
    });
    for (const key of Object.keys(view.column_formats ?? {})) {
      if (!view.columns.includes(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["column_formats", key],
          message: "格式键必须来自 columns",
        });
      }
    }
    for (const key of Object.keys(view.column_decimals ?? {})) {
      if (!view.columns.includes(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["column_decimals", key],
          message: "小数位键必须来自 columns",
        });
      }
    }
    for (const key of Object.keys(view.column_roles)) {
      if (!view.columns.includes(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["column_roles", key],
          message: "角色键必须来自 columns",
        });
      }
    }
    for (const column of view.columns) {
      if (view.column_roles[column] === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["column_roles", column],
          message: "每个结果列都必须声明语义角色",
        });
      }
    }
    view.structure_shares?.forEach((share, index) => {
      for (const field of ["measure", "numerator"] as const) {
        if (!view.columns.includes(share[field])) {
          ctx.addIssue({
            code: "custom",
            path: ["structure_shares", index, field],
            message: `${field} 必须来自 columns`,
          });
        }
      }
    });
  });

// MCP 工具输出 schema 直接展开此 raw shape，不可合并进 QUERY_PAYLOAD_SCHEMA。
export const QUERY_PAYLOAD_OUTPUT = {
  analysis_id: z.string().optional(),
  view_id: z.string().optional(),
  title: z.string().optional(),
  view: VIEW_BLOCK_SCHEMA,
  observation_scopes: z.array(z.string()),
  data_as_of: z.string(),
  time_context: PUBLIC_TIME_CONTEXT_SCHEMA,
  capabilities: OUTPUT_CAPABILITIES_SCHEMA.optional(),
} satisfies z.core.$ZodShape;

export const QUERY_PAYLOAD_SCHEMA = z.strictObject(QUERY_PAYLOAD_OUTPUT);

export type ObservationPeriod = z.infer<typeof OBSERVATION_PERIOD_SCHEMA>;
export function observationStatus(period: ObservationPeriod): string {
  if (period.status === "not_observed") return "未观测";
  return period.status === "no_release" ? "未投放" : "已观测";
}

export function observationSummary(period: ObservationPeriod): string {
  const occurrence = period.occurrence;
  const requested =
    period.requested_date ??
    (occurrence ? undefined : period.requested_id) ??
    (period.requested &&
      (period.requested.from === period.requested.to
        ? period.requested.to
        : `${period.requested.from} 至 ${period.requested.to}`));
  const name = occurrence?.title ?? occurrence?.id;
  const details = occurrence
    ? [...new Set([occurrence.id, occurrence.date])].filter((part) => part !== name)
    : [];
  const label =
    occurrence && (details.length ? `期次 ${name}（${details.join("，")}）` : `期次 ${name}`);
  return [requested, observationStatus(period), label].filter(Boolean).join(" · ");
}

export type CompositionPeriod = z.infer<typeof COMPOSITION_PERIOD_SCHEMA>;
export type QueryNote = z.infer<typeof QUERY_NOTE_SCHEMA>;
export type StructureShare = z.infer<typeof STRUCTURE_SHARE_SCHEMA>;
export type PublicTimeContext = z.infer<typeof PUBLIC_TIME_CONTEXT_SCHEMA>;
export type ResultTime = z.infer<typeof RESULT_TIME_SCHEMA>;
export type TotalPeriodValue = z.infer<typeof TOTAL_PERIOD_SCHEMA>;
export type OutputProvenance = z.infer<typeof OUTPUT_PROVENANCE_SCHEMA>;
export type ViewBlock = z.infer<typeof VIEW_BLOCK_SCHEMA>;
export type QueryPayload = z.infer<typeof QUERY_PAYLOAD_SCHEMA>;
export type ExportLink = z.infer<typeof EXPORT_LINK_SCHEMA>;
export type OutputCapabilities = z.infer<typeof OUTPUT_CAPABILITIES_SCHEMA>;

export function isColumnFormat(value: unknown): value is ColumnFormat {
  return COLUMN_FORMAT_SCHEMA.safeParse(value).success;
}

export type ExportResourceLink = {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType: string;
};

export const EXPORT_RESOURCE_META_KEY = "ai.pa/export_resource";
export const FULL_ROWS_META_KEY = "ai.pa/full_rows";
export type FullRowsBlock = { rows: (string | number | null)[][] };

export const FULL_ROWS_BLOCK_SCHEMA = z.strictObject({
  rows: z.array(ROW_SCHEMA),
});

export const EXPORT_RESOURCE_LINK_SCHEMA = z.strictObject({
  type: z.literal("resource_link"),
  uri: z.string().startsWith("pa://export/"),
  name: z.string().min(1),
  mimeType: z.string().startsWith("text/csv"),
});

export function freshnessLabel(payload: QueryPayload): string {
  const sources = payload.time_context;
  const actual = [...new Set(sources.map((source) => source.actual_through))].sort();
  const plans = [
    ...new Set(sources.flatMap((source) => (source.plan_through ? [source.plan_through] : []))),
  ].sort();
  if (!plans.length) return `数据截至 ${actual.at(-1) ?? payload.data_as_of}`;
  return `实际截至 ${actual.join(" / ") || payload.data_as_of} · 计划截至 ${plans.join(" / ")}`;
}

export function mergeFullRows(
  payload: QueryPayload,
  full: FullRowsBlock | null | undefined,
): QueryPayload {
  if (!full) return payload;
  return {
    ...payload,
    view: { ...payload.view, rows: full.rows },
  };
}
