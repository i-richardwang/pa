import type { AccessScope } from "../contracts/access_scope.js";

export class CubeGatewayError extends Error {
  override name = "CubeGatewayError";

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
  }
}

export type SqlParameter = string | number | boolean | null;
export type CubeCell = string | number | null;

export type GeneratedSqlStatement = {
  window: { from: string; to: string } | null;
  sql: string;
  params: SqlParameter[];
};

export interface CubeMember {
  name: string;
  title: string;
  shortTitle?: string;
  description?: string;
  // Cube /v1/meta 中度量的 type 固定为 "number"，真实聚合类型在 aggType。
  type: string;
  aggType?: string;
  format?: string;
  // Cube /v1/meta 视图成员指向底层 cube 成员的原始名，用于跨视图归并同一规范成员。
  aliasMember?: string;
  meta?: Record<string, unknown>;
}

export interface CubeHierarchy {
  name: string;
  title?: string;
  levels: string[];
}

export interface CubeView {
  name: string;
  title: string;
  description?: string;
  meta?: Record<string, unknown>;
  measures: CubeMember[];
  dimensions: CubeMember[];
  internalMeasures?: CubeMember[];
  internalDimensions?: CubeMember[];
  hierarchies?: CubeHierarchy[];
}

export interface CubeFilterCondition {
  member: string;
  operator: string;
  values?: string[];
}

export type CubeFilter = CubeFilterCondition | { or: CubeFilter[] } | { and: CubeFilter[] };

export interface CubeTimeDimension {
  dimension: string;
  granularity?: "month" | "year";
  dateRange?: [string, string];
  compareDateRange?: [string, string][];
}

export interface CubeQuery {
  measures?: string[];
  dimensions?: string[];
  filters?: CubeFilter[];
  timeDimensions?: CubeTimeDimension[];
  order?: [string, "asc" | "desc"][];
  limit?: number;
  offset?: number;
}

export interface LoadResponse {
  data: Record<string, CubeCell>[];
  annotation: {
    measures: Record<string, { title: string; description?: string }>;
    dimensions: Record<string, { title: string; description?: string }>;
  };
}

export type TimeSourceContext = {
  actualThrough: string;
  availableThrough: string;
  planThrough?: string;
};

export type TimeContext = {
  dataAsOf: string;
  sources: Record<string, TimeSourceContext>;
};

export type CubeSecurityContext = {
  subject: string;
  groups: string[];
  accessScope: AccessScope;
};

export type CubeGateway = {
  meta(context: CubeSecurityContext): Promise<CubeView[]>;
  load(query: CubeQuery, context: CubeSecurityContext): Promise<LoadResponse>;
  loadMulti(query: CubeQuery, context: CubeSecurityContext): Promise<LoadResponse[]>;
  sql(query: CubeQuery, context: CubeSecurityContext): Promise<GeneratedSqlStatement[]>;
  timeContext(): Promise<TimeContext>;
};
