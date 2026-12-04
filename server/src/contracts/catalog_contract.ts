import { z } from "zod";
import { YEAR_MONTH_REGEX } from "../semantic_core/year_month.js";
import { ACCESS_SCOPE_DEFINITION_SCHEMA, type AccessScopeDefinition } from "./access_scope.js";
import {
  METRIC_DOMAIN_ID_PATTERN,
  type MetricDomainId,
} from "../semantic_core/metric_domain_id.js";
import { METRIC_TIME_INPUT, type MetricTime } from "../semantic_core/time_contract.js";
import type { ReportCalculationKind } from "../semantic_core/report_calculation.js";
import type { MeasureQueryCapabilities } from "../semantic_core/query_feasibility.js";

export type CatalogDimensionKind = "categorical" | "overlapping";

export type PublicCatalogFormula = {
  numerator: string;
  denominator: string;
  numerator_id?: string;
  denominator_id?: string;
};

type PublicCatalogMemberBase = {
  id: string;
  title: string;
  description: string;
  format?: string;
  ai_context?: string;
  sensitivity?: "restricted";
};

export type PublicCatalogMeasure = PublicCatalogMemberBase & {
  kind: "measure";
  records_available?: true;
  data_as_of?: string;
  query_capabilities: MeasureQueryCapabilities;
  report_calculations?: ReportCalculationKind[];
  formula?: PublicCatalogFormula;
  relation?: { kind: "structure_share"; numerator_id: string };
  time: MetricTime;
};

export type PublicCatalogDimension = PublicCatalogMemberBase & {
  kind: "dimension";
  dimension_kind?: CatalogDimensionKind;
  dimension_group: { id: string; title: string };
  entity_label?: string;
};

export type PublicCatalogMember = PublicCatalogMeasure | PublicCatalogDimension;

export function isSearchableCatalogDimension(
  member: { kind: PublicCatalogMember["kind"]; dimension_kind?: CatalogDimensionKind } | undefined,
): boolean {
  return (
    member?.kind === "dimension" &&
    (member.dimension_kind === "categorical" || member.dimension_kind === "overlapping")
  );
}

export type PublicMetricDomain = {
  id: MetricDomainId;
  title: string;
  query_contract?: string;
  time_context_title?: string;
  synonyms: string[];
  measure_ids: string[];
  dimension_ids: string[];
};

export type PublicCatalogDocument = {
  access_scope: AccessScopeDefinition;
  observation_scopes: string[];
  data_as_of: string;
  time_context: {
    title: string;
    actual_through: string;
    available_through: string;
    plan_through?: string;
  }[];
  metric_domains: PublicMetricDomain[];
  measures: PublicCatalogMeasure[];
  dimensions: PublicCatalogDimension[];
};

export type CatalogDimensionValues = {
  dimension: string;
  title: string;
  values: string[];
  truncated?: string;
};

export const MEASURE_DATA_AS_OF_SCHEMA = z
  .string()
  .regex(YEAR_MONTH_REGEX)
  .optional()
  .describe("该指标滚动期间所依据的实际数据截止月");

export const MEASURE_QUERY_CAPABILITIES_SCHEMA: z.ZodType<MeasureQueryCapabilities> =
  z.strictObject({
    dimension_ids: z.array(z.string()).describe("可用于分组、筛选和排序的维度 id"),
    hierarchies: z
      .array(z.array(z.string()))
      .optional()
      .describe("该指标可用的维度层级，每条从粗到细排列"),
    grouping: z
      .strictObject({
        minimum_varying_dimensions: z
          .int()
          .positive()
          .describe("查询该指标至少需要的分组维度数；筛选成单个值的维度不计入"),
      })
      .optional(),
  });

const CATALOG_MEMBER_BASE_SCHEMA = z.strictObject({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  format: z.string().optional(),
  ai_context: z.string().optional(),
  sensitivity: z.literal("restricted").optional(),
});

const CATALOG_MEASURE_SCHEMA: z.ZodType<PublicCatalogMeasure> = CATALOG_MEMBER_BASE_SCHEMA.extend({
  kind: z.literal("measure"),
  records_available: z.literal(true).optional(),
  data_as_of: MEASURE_DATA_AS_OF_SCHEMA,
  query_capabilities: MEASURE_QUERY_CAPABILITIES_SCHEMA,
  report_calculations: z.array(z.literal("percent_of_total")).optional(),
  formula: z
    .strictObject({
      numerator: z.string(),
      denominator: z.string(),
      numerator_id: z.string().optional(),
      denominator_id: z.string().optional(),
    })
    .optional(),
  relation: z
    .strictObject({ kind: z.literal("structure_share"), numerator_id: z.string() })
    .optional(),
  time: METRIC_TIME_INPUT,
});

const CATALOG_DIMENSION_SCHEMA: z.ZodType<PublicCatalogDimension> =
  CATALOG_MEMBER_BASE_SCHEMA.extend({
    kind: z.literal("dimension"),
    dimension_kind: z.enum(["categorical", "overlapping"]).optional(),
    dimension_group: z.strictObject({ id: z.string(), title: z.string() }),
    entity_label: z.string().optional(),
  });

const METRIC_DOMAIN_SCHEMA: z.ZodType<PublicMetricDomain> = z.strictObject({
  id: z.string().regex(METRIC_DOMAIN_ID_PATTERN) as z.ZodType<MetricDomainId>,
  title: z.string(),
  query_contract: z.string().optional(),
  time_context_title: z.string().optional(),
  synonyms: z.array(z.string()),
  measure_ids: z.array(z.string()),
  dimension_ids: z.array(z.string()),
});

export const PUBLIC_CATALOG_DOCUMENT_SCHEMA: z.ZodType<PublicCatalogDocument> = z.strictObject({
  access_scope: ACCESS_SCOPE_DEFINITION_SCHEMA,
  observation_scopes: z.array(z.string()),
  data_as_of: z.string(),
  time_context: z.array(
    z.strictObject({
      title: z.string(),
      actual_through: z.string(),
      available_through: z.string(),
      plan_through: z.string().optional(),
    }),
  ),
  metric_domains: z.array(METRIC_DOMAIN_SCHEMA),
  measures: z.array(CATALOG_MEASURE_SCHEMA),
  dimensions: z.array(CATALOG_DIMENSION_SCHEMA),
});

export const CATALOG_DIMENSION_VALUES_SCHEMA: z.ZodType<CatalogDimensionValues> = z.strictObject({
  dimension: z.string(),
  title: z.string(),
  values: z.array(z.string()),
  truncated: z.string().optional(),
});
