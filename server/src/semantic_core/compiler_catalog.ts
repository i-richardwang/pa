import type { MetricDomainId } from "./metric_domain_id.js";
import type { ReportCalculationKind } from "./report_calculation.js";
import type { TimeComparisonPolicy } from "./time_source.js";
import type { AccessScopeDefinition } from "./access_scope_definition.js";
import type { MeasureQueryCapabilities } from "./query_feasibility.js";
import type { MetricTime } from "./time_contract.js";

export type CompilerCatalogFormula = {
  numerator: string;
  denominator: string;
};

export type CompilerCatalogAvailability = {
  view: string;
  member: string;
  // 为 true 时仅用于明细查询，普通聚合分析必须跳过该绑定。
  detail?: true;
  records_available?: true;
};

type CompilerCatalogMemberBase = {
  id: string;
  name: string;
  metric_domain_id?: MetricDomainId;
  title: string;
  description: string;
  format?: string;
  ai_context?: string;
  sensitivity?: "restricted";
  dimension_kind?: "categorical" | "overlapping";
  dimension_group?: { id: string; title: string };
  records_available?: true;
  incompatible_dimensions?: string[];
  report_calculations?: ReportCalculationKind[];
  formula?: CompilerCatalogFormula;
  relation?: { kind: "structure_share"; numerator_id: string };
  available_in: CompilerCatalogAvailability[];
};

export type CompilerCatalogMeasure = CompilerCatalogMemberBase & {
  kind: "measure";
  query_capabilities: MeasureQueryCapabilities;
  time: MetricTime;
};

export type CompilerCatalogDimension = CompilerCatalogMemberBase & {
  kind: "dimension";
  entity_label?: string;
};

export type CompilerCatalogMember = CompilerCatalogMeasure | CompilerCatalogDimension;

export type CompilerCatalogView = {
  name: string;
  title: string;
  time_source?: string;
  comparison_policy: TimeComparisonPolicy;
  observation?: string;
  hierarchies?: string[][];
};

export type CompilerCatalogMetricDomain = {
  id: MetricDomainId;
  title: string;
  query_contract: string;
  time_source: string;
  synonyms: string[];
};

export type CompilerCatalog = {
  access_scope: AccessScopeDefinition;
  observation_scopes: string[];
  views: CompilerCatalogView[];
  metric_domains: CompilerCatalogMetricDomain[];
  measures: CompilerCatalogMeasure[];
  dimensions: CompilerCatalogDimension[];
};
