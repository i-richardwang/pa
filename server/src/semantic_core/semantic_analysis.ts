import { z } from "zod";
import { validateDerivedColumns } from "./analysis_graph.js";
import { GRAND_TOTAL_DESCRIPTION } from "./analysis_spec.js";
import { COLUMN_FORMATS, type ColumnFormat } from "./query_payload.js";
import { COLUMN_TIME_INPUT, TIME_INTENT_INPUT, type BusinessTime } from "./time_contract.js";

const SEMANTIC_MEMBER_NAME = /^[a-z][a-z0-9_]*$/;
const SEMANTIC_MEASURE_ID = z
  .string()
  .regex(/^measure:[a-z][a-z0-9_]*$/)
  .max(120)
  .describe("catalog 返回的语义指标 id（measure:...）");
const SEMANTIC_DIMENSION_ID = z
  .string()
  .regex(/^dimension:[a-z][a-z0-9_]*$/)
  .max(120)
  .describe("catalog 返回的语义维度 id（dimension:...）");
const SEMANTIC_QUERY_MEMBER_ID = z
  .string()
  .max(120)
  .refine((value) => {
    const [kind, name, extra] = value.split(":");
    return (
      extra === undefined &&
      (kind === "measure" || kind === "dimension") &&
      SEMANTIC_MEMBER_NAME.test(name ?? "")
    );
  })
  .describe("catalog 返回的语义成员 id");
const SEMANTIC_FILTER_VALUES = z
  .array(z.string().trim().min(1))
  .min(1)
  .describe("要包含或排除的真实分类值；至少一项，多项按集合处理")
  .overwrite((values) =>
    [...new Set(values)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
  );
const SEMANTIC_SOURCE_ROLE = z
  .enum(["query", "joined"])
  .describe("query=顶层 query，joined=derived.joined.query");

export type SemanticSourceRole = z.infer<typeof SEMANTIC_SOURCE_ROLE>;

const CALCULATION_ID = z
  .string()
  .regex(/^calculation:[a-z][a-z0-9_]*$/)
  .max(120);

export const SEMANTIC_PERCENT_OF_TOTAL_CALCULATION_INPUT = z.strictObject({
  id: CALCULATION_ID,
  title: z.string().trim().min(1).max(30),
  kind: z.literal("percent_of_total"),
  measure: SEMANTIC_MEASURE_ID,
  category_dimension: SEMANTIC_DIMENSION_ID.describe("从分母分组中移除的分类维度 id"),
});

export type SemanticPercentOfTotalCalculation = z.infer<
  typeof SEMANTIC_PERCENT_OF_TOTAL_CALCULATION_INPUT
>;

const SEMANTIC_GROUP_SORT = z.strictObject({
  dimension: SEMANTIC_DIMENSION_ID,
  by: z
    .union([z.literal("name"), SEMANTIC_MEASURE_ID])
    .describe("排序依据；name 表示按分组名称，指标 id 表示按该指标数值"),
  direction: z.enum(["asc", "desc"]),
  max_items: z
    .int()
    .positive()
    .max(20)
    .optional()
    .describe("最多保留的完整分组数量；省略即展示全部分组，不做 Top-N 截取"),
});

export const SEMANTIC_SUMMARY_INPUT = z.strictObject({
  mode: z.literal("grand_total").describe(GRAND_TOTAL_DESCRIPTION),
});

export type SemanticSummary = z.infer<typeof SEMANTIC_SUMMARY_INPUT>;

export const SEMANTIC_QUERY_VIEW_INPUT = z
  .strictObject({
    view_title: z.string().min(1).max(30).optional(),
    measures: z.array(SEMANTIC_MEASURE_ID).optional(),
    dimensions: z.array(SEMANTIC_DIMENSION_ID).optional(),
    filters: z
      .array(
        z.strictObject({
          member: SEMANTIC_DIMENSION_ID,
          relation: z
            .enum(["one_of", "none_of"])
            .describe("one_of 保留值属于给定集合的记录；none_of 排除值属于给定集合的记录"),
          values: SEMANTIC_FILTER_VALUES,
        }),
      )
      .describe("同一 member 最多一条")
      .optional(),
    time: TIME_INTENT_INPUT,
    group_sort: SEMANTIC_GROUP_SORT.optional(),
    calculations: z.array(SEMANTIC_PERCENT_OF_TOTAL_CALCULATION_INPUT).max(1).optional(),
    summary: SEMANTIC_SUMMARY_INPUT.optional(),
  })
  .superRefine((view, context) => {
    if (!view.measures?.length && !view.dimensions?.length) {
      context.addIssue({
        code: "custom",
        message: "measures 与 dimensions 至少提供一个",
      });
    }
    if (view.summary && (!view.measures?.length || !view.dimensions?.length)) {
      context.addIssue({
        code: "custom",
        path: ["summary"],
        message: "总体行只适用于同时包含指标与业务分组维度的查询",
      });
    }
    const calculations = view.calculations ?? [];
    const calculationIds = calculations.map((calculation) => calculation.id);
    if (new Set(calculationIds).size !== calculationIds.length) {
      context.addIssue({
        code: "custom",
        path: ["calculations"],
        message: "临时计算 id 不能重复",
      });
    }
    for (const [index, calculation] of calculations.entries()) {
      if (!view.measures?.includes(calculation.measure)) {
        context.addIssue({
          code: "custom",
          path: ["calculations", index, "measure"],
          message: "构成占比的基础指标必须同时出现在 measures 中",
        });
      }
      if (!view.dimensions?.includes(calculation.category_dimension)) {
        context.addIssue({
          code: "custom",
          path: ["calculations", index, "category_dimension"],
          message: "构成占比的分类维度必须同时出现在 dimensions 中",
        });
      }
    }
    const filterMembers = (view.filters ?? []).map((filter) => filter.member);
    const duplicateFilterMember = filterMembers.find(
      (member, index) => filterMembers.indexOf(member) !== index,
    );
    if (duplicateFilterMember) {
      context.addIssue({
        code: "custom",
        path: ["filters"],
        message: `同一维度只能声明一条筛选；请把 ${duplicateFilterMember} 的多个值合并到同一 values`,
      });
    }
    if (!view.group_sort) return;
    const dimensions = new Set(view.dimensions ?? []);
    if (!dimensions.has(view.group_sort.dimension)) {
      context.addIssue({
        code: "custom",
        path: ["group_sort", "dimension"],
        message: "分组排序配置的 dimension 必须同时出现在 dimensions 中",
      });
    }
    const byMeasure = view.measures?.includes(view.group_sort.by) ?? false;
    const byName = view.group_sort.by === "name";
    if (!byMeasure && !byName) {
      context.addIssue({
        code: "custom",
        path: ["group_sort", "by"],
        message: 'group_sort.by 必须是查询中的指标，或使用 "name" 表示按名称排序',
      });
    }
    if (view.group_sort.max_items && !view.measures?.length) {
      context.addIssue({
        code: "custom",
        path: ["group_sort", "max_items"],
        message: "限制分组最大项数时至少需要一个查询指标",
      });
    }
  });

export type SemanticQueryView = z.infer<typeof SEMANTIC_QUERY_VIEW_INPUT>;
export type PlannableQuery = Omit<SemanticQueryView, "time"> & { time: BusinessTime };

export type SemanticColumnOperand = { member: string; source: SemanticSourceRole };
export type SemanticCarriedColumn = SemanticColumnOperand & { as: string };
export type SemanticLiteralOperand = { lit: number };
export type SemanticExprNode = {
  op: "+" | "-" | "*" | "/";
  left: SemanticExprNode | SemanticColumnOperand | SemanticLiteralOperand;
  right: SemanticExprNode | SemanticColumnOperand | SemanticLiteralOperand;
};
export type SemanticDerivedColumn =
  | SemanticCarriedColumn
  | { expr: SemanticExprNode; as: string; format?: ColumnFormat };
export type SemanticDerivedView = {
  view_title: string;
  joined?: {
    query: SemanticQueryView;
    on: string[];
    how: "left" | "inner" | "full";
  };
  columns: SemanticDerivedColumn[];
  order?: { by: string; direction: "asc" | "desc" }[];
  limit?: number;
  summary?: SemanticSummary;
};

const SEMANTIC_COLUMN_OPERAND = z.strictObject({
  member: SEMANTIC_QUERY_MEMBER_ID,
  source: SEMANTIC_SOURCE_ROLE,
});
// 格式须与下方 MEASURE_CHANNEL_FIELD 和 DIMENSION_CHANNEL_FIELD 的无前缀标识符保持一致。
const DERIVED_OUTPUT_NAME = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, "派生输出列名使用 ASCII snake_case")
  .max(120);
const SEMANTIC_CARRIED_COLUMN = SEMANTIC_COLUMN_OPERAND.extend({
  as: DERIVED_OUTPUT_NAME,
});
const SEMANTIC_LITERAL_OPERAND = z.strictObject({ lit: z.number() });
const SEMANTIC_EXPR_NODE: z.ZodType<SemanticExprNode> = z.lazy(() =>
  z.strictObject({
    op: z.enum(["+", "-", "*", "/"]),
    left: z.union([SEMANTIC_EXPR_NODE, SEMANTIC_COLUMN_OPERAND, SEMANTIC_LITERAL_OPERAND]),
    right: z.union([SEMANTIC_EXPR_NODE, SEMANTIC_COLUMN_OPERAND, SEMANTIC_LITERAL_OPERAND]),
  }),
);

export const SEMANTIC_DERIVED_VIEW_INPUT: z.ZodType<SemanticDerivedView> = z.strictObject({
  view_title: z.string().min(1).max(30),
  joined: z
    .strictObject({
      query: SEMANTIC_QUERY_VIEW_INPUT,
      on: z.array(SEMANTIC_DIMENSION_ID).min(1),
      how: z.enum(["left", "inner", "full"]).describe("以顶层 query 为左表"),
    })
    .optional()
    .describe("跨两个查询逐行算术时的第二个查询与关联键"),
  columns: z
    .array(
      z.union([
        SEMANTIC_CARRIED_COLUMN,
        z.strictObject({
          expr: SEMANTIC_EXPR_NODE,
          as: DERIVED_OUTPUT_NAME,
          format: z.enum(COLUMN_FORMATS).optional(),
        }),
      ]),
    )
    .min(1),
  order: z
    .array(z.strictObject({ by: DERIVED_OUTPUT_NAME, direction: z.enum(["asc", "desc"]) }))
    .optional(),
  limit: z.int().positive().max(1000).optional(),
  summary: SEMANTIC_SUMMARY_INPUT.optional(),
});

export type SemanticAnalysisView = SemanticQueryView | SemanticDerivedView;

const MEASURE_CHANNEL_FIELD = z
  .string()
  .max(120)
  .regex(
    /^(?:(?:measure|calculation):)?[a-z][a-z0-9_]*$/,
    "指标通道只接受语义指标 id、报告内计算 id 或派生输出列名；维度不能画成系列",
  );
const DIMENSION_CHANNEL_FIELD = z
  .string()
  .max(120)
  .regex(
    /^(?:dimension:)?[a-z][a-z0-9_]*$/,
    "分类通道只接受语义维度 id 或派生输出列名；指标不能当分类轴",
  );
const PRESENTATION_SERIES = z
  .array(MEASURE_CHANNEL_FIELD)
  .min(1)
  .optional()
  .describe("主指标系列；省略时使用已查询指标");
const PRESENTATION_SECONDARY_SERIES = z
  .array(MEASURE_CHANNEL_FIELD)
  .min(1)
  .optional()
  .describe("副 Y 轴指标；省略时按单位自动分轴，与 group_by 互斥");
const PRESENTATION_CATEGORY = DIMENSION_CHANNEL_FIELD.optional().describe(
  "分类轴维度；仅单个维度时可省略",
);
const PRESENTATION_GROUP_BY = DIMENSION_CHANNEL_FIELD.optional().describe(
  "拆分系列维度；与多主指标互斥",
);
export const SEMANTIC_VIEW_INTENT_INPUT = z
  .discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("table"),
      columns: z
        .array(DIMENSION_CHANNEL_FIELD)
        .min(1)
        .optional()
        .describe(
          "table 专用有序列轴：time、metrics 或分组维度 id（单指标不可入列轴）；其余维度放行上，指标与时间同列默认 [metrics, time]",
        ),
    }),
    z.strictObject({
      type: z.literal("kpi"),
    }),
    z.strictObject({
      type: z.literal("line"),
      series: PRESENTATION_SERIES,
      secondary_series: PRESENTATION_SECONDARY_SERIES,
      group_by: PRESENTATION_GROUP_BY,
    }),
    z.strictObject({
      type: z.literal("bar"),
      category: PRESENTATION_CATEGORY,
      series: PRESENTATION_SERIES,
      secondary_series: PRESENTATION_SECONDARY_SERIES,
      annotations: z
        .array(MEASURE_CHANNEL_FIELD)
        .optional()
        .describe("辅助标注指标（如结构占比），不能与 series 重复"),
      group_by: PRESENTATION_GROUP_BY,
      stack: z.boolean().optional().describe("需同时声明 group_by；true 堆叠，false 并列"),
    }),
    z.strictObject({
      type: z.literal("pie"),
      category: PRESENTATION_CATEGORY,
      series: z.array(MEASURE_CHANNEL_FIELD).length(1).optional(),
    }),
  ])
  .superRefine((chart, context) => {
    if (chart.type === "table" && chart.columns) {
      if (new Set(chart.columns).size !== chart.columns.length) {
        context.addIssue({
          code: "custom",
          path: ["columns"],
          message: "presentation.columns 不能包含重复列轴",
        });
      }
    }
    if ((chart.type === "line" || chart.type === "bar") && chart.secondary_series) {
      if (chart.group_by) {
        context.addIssue({
          code: "custom",
          path: ["secondary_series"],
          message: "presentation.secondary_series 与 group_by 互斥：拆分系列只画一个指标",
        });
      }
      if (chart.series?.some((member) => chart.secondary_series?.includes(member))) {
        context.addIssue({
          code: "custom",
          path: ["secondary_series"],
          message: "presentation.secondary_series 不能与 series 重复",
        });
      }
    }
    if (chart.type === "bar" && chart.stack !== undefined && !chart.group_by) {
      context.addIssue({
        code: "custom",
        path: ["stack"],
        message: "presentation.stack 仅用于 bar 且需同时声明 group_by",
      });
    }
  });

export type SemanticViewIntent = z.infer<typeof SEMANTIC_VIEW_INTENT_INPUT>;
export type PlottedIntentType = Extract<SemanticViewIntent["type"], "line" | "bar" | "pie">;

const ANALYSIS_SHAPE_GUIDANCE =
  "直接分析使用 title / query / derived：分组、时间与筛选一致的多个指标合并进 " +
  "query.measures；需要跨查询逐行算术时把第二个查询放进 derived.joined；并列跨期指标用 composition；" +
  "属于不同业务问题则分成多次 run_analysis。呈现意图写在与 analysis 平级的 view 参数里，" +
  "不放进分析定义";

const DIRECT_ANALYSIS_INPUT = z.strictObject(
  {
    title: z.string().min(1).max(100).optional(),
    query: SEMANTIC_QUERY_VIEW_INPUT.describe("同分组、期间与筛选的多指标合并写入 measures"),
    derived: SEMANTIC_DERIVED_VIEW_INPUT.optional().describe(
      "逐行算术派生；目录已有正式指标时勿复刻",
    ),
  },
  {
    error: (issue) => (issue.code === "unrecognized_keys" ? ANALYSIS_SHAPE_GUIDANCE : undefined),
  },
);

export const COMPOSITION_COLUMN_LIMITS = { min: 2, max: 12 } as const;

const COMPOSITION_COLUMN = z.strictObject({
  id: DERIVED_OUTPUT_NAME,
  title: z.string().trim().min(1).max(60).optional(),
  measure: SEMANTIC_MEASURE_ID,
  time: COLUMN_TIME_INPUT,
});

const COMPOSITION_ANALYSIS_INPUT = z.strictObject({
  title: z.string().min(1).max(100).optional(),
  composition: z.strictObject({
    group_by: SEMANTIC_DIMENSION_ID.describe("目录中带 entity_label 的实体键维度 id"),
    baseline: DERIVED_OUTPUT_NAME.optional().describe("行基准列 id；省略取各列实体并集"),
    columns: z
      .array(COMPOSITION_COLUMN)
      .min(COMPOSITION_COLUMN_LIMITS.min)
      .max(COMPOSITION_COLUMN_LIMITS.max),
    filters: SEMANTIC_QUERY_VIEW_INPUT.shape.filters,
  }),
});

function analysisValidationMessage(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .map(({ path, message }) => (path.length ? `${z.core.toDotPath(path)}：${message}` : message))
    .join("；");
}

export const ANALYSIS_DEFINITION_INPUT = z.union(
  [DIRECT_ANALYSIS_INPUT, COMPOSITION_ANALYSIS_INPUT],
  {
    error: (issue) => {
      if (issue.code !== "invalid_union" || typeof issue.input !== "object" || !issue.input)
        return ANALYSIS_SHAPE_GUIDANCE;
      const query = "query" in issue.input;
      const composition = "composition" in issue.input;
      if (query === composition) return ANALYSIS_SHAPE_GUIDANCE;
      const issues = issue.errors[query ? 0 : 1];
      return issues?.length ? analysisValidationMessage(issues) : ANALYSIS_SHAPE_GUIDANCE;
    },
  },
);

export type AnalysisDefinition = z.infer<typeof ANALYSIS_DEFINITION_INPUT>;

export class AnalysisDefinitionError extends Error {
  override name = "AnalysisDefinitionError";
}

export class ViewIntentError extends Error {
  override name = "ViewIntentError";
}

function semanticOperands(column: SemanticDerivedColumn): SemanticColumnOperand[] {
  if ("member" in column) return [column];
  const operands: SemanticColumnOperand[] = [];
  const visit = (node: SemanticExprNode | SemanticColumnOperand | SemanticLiteralOperand): void => {
    if ("member" in node) operands.push(node);
    else if ("op" in node) {
      visit(node.left);
      visit(node.right);
    }
  };
  visit(column.expr);
  return operands;
}

export const SEMANTIC_DERIVED_VIEW_ID = "result";

export function semanticResultView(
  definition: AnalysisDefinition,
): SemanticAnalysisView | undefined {
  return "query" in definition ? (definition.derived ?? definition.query) : undefined;
}

export function semanticResultViewId(definition: AnalysisDefinition): string {
  return "composition" in definition || definition.derived ? SEMANTIC_DERIVED_VIEW_ID : "query";
}

export function semanticSourceViews(
  definition: AnalysisDefinition,
): { role: SemanticSourceRole; query: SemanticQueryView }[] {
  if ("composition" in definition) return [];
  const joined = definition.derived?.joined;
  return [
    { role: "query", query: definition.query },
    ...(joined ? [{ role: "joined" as const, query: joined.query }] : []),
  ];
}

export function parseAnalysisDefinition(value: unknown): AnalysisDefinition {
  const parsed = ANALYSIS_DEFINITION_INPUT.safeParse(value);
  if (!parsed.success) {
    throw new AnalysisDefinitionError(
      `分析定义无效：${analysisValidationMessage(parsed.error.issues)}`,
    );
  }
  try {
    if ("composition" in parsed.data) {
      const { columns, baseline, filters } = parsed.data.composition;
      const ids = new Set(columns.map((column) => column.id));
      if (ids.size !== columns.length) throw new Error("组合表列 id 必须唯一");
      if (baseline && !ids.has(baseline)) throw new Error("行基准必须引用本组合表的列");
      if (new Set(filters?.map((filter) => filter.member)).size !== (filters?.length ?? 0)) {
        throw new Error("同一维度只能声明一条筛选");
      }
      return parsed.data;
    }
    const { derived } = parsed.data;
    const sources = semanticSourceViews(parsed.data);
    if (derived) {
      const usesJoined = derived.columns.some((column) =>
        semanticOperands(column).some((operand) => operand.source === "joined"),
      );
      if (usesJoined && !derived.joined) {
        throw new Error(
          `派生结果「${derived.view_title}」的列引用了 joined，但没有声明 derived.joined；` +
            "补上第二个查询与它的关联合同，或把这些列改成引用 query",
        );
      }
      validateDerivedColumns(
        derived,
        sources.map(({ role }) => role),
        {
          operands: (column) =>
            semanticOperands(column).map((operand) => ({ source: operand.source })),
          outputName: (column) => column.as,
        },
      );
      for (const { role, query } of sources) {
        if (!query.view_title?.trim()) {
          throw new Error(
            `声明 derived 时每个来源查询都必须提供 view_title；来源 ${role} 缺少标题`,
          );
        }
        if (query.calculations?.length) {
          throw new Error(
            `报告级构成占比只能声明在直接交付的查询上；来源 ${role} 是 derived 的中间节点`,
          );
        }
        if (query.group_sort) {
          throw new Error(`分组排序只能声明在直接交付的查询上；中间查询 ${role} 不能独立选择分组`);
        }
      }
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof AnalysisDefinitionError) throw error;
    throw new AnalysisDefinitionError(error instanceof Error ? error.message : "分析定义无效", {
      cause: error,
    });
  }
}

export function parseSemanticViewIntent(value: unknown): SemanticViewIntent {
  const parsed = SEMANTIC_VIEW_INTENT_INPUT.safeParse(value);
  if (!parsed.success) {
    throw new ViewIntentError(
      `视图意图无效：${parsed.error.issues.map((issue) => issue.message).join("；")}`,
    );
  }
  return parsed.data;
}
