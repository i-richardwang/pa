import { columnDisplayTitle } from "#/lib/query_history";
import { sortWaves } from "#/lib/catalog_waves";
import type {
  CatalogDto,
  Presentation,
  PrincipalDto,
  SemanticQuery,
  ValueFormat,
  Wave,
} from "@pa/semantic";

export type QueryColumn = SemanticQuery["columns"][number];
export type MetricColumn = Extract<QueryColumn, { kind: "metric" }>;
export type PercentOfTotalColumn = Extract<QueryColumn, { kind: "percent_of_total" }>;
export type CalcColumn = Extract<QueryColumn, { kind: "calc" }>;
export type CalcOperand = CalcColumn["expr"]["left"];
export type CalcOperator = CalcColumn["expr"]["op"];
export type QueryFilter = NonNullable<SemanticQuery["filters"]>[number];
export type FilterOperator = QueryFilter["op"];
type HavingRule = NonNullable<SemanticQuery["having"]>[number];
export type HavingOperator = HavingRule["op"];
export type FilterScalar = string | number | boolean;

export type WorkbenchDraft = {
  name: string;
  query: SemanticQuery;
  presentation: Presentation;
  visibility: "private" | "shared";
  is_official: boolean;
};

export const FILTER_OP_LABELS: Record<FilterOperator, string> = {
  one_of: "属于",
  none_of: "排除",
  gt: "大于",
  gte: "大于等于",
  lt: "小于",
  lte: "小于等于",
  between: "区间",
};

export const ENUMERATED_FILTER_OPS: readonly ("one_of" | "none_of")[] = ["one_of", "none_of"];

export const NUMERIC_FILTER_OPS: readonly ("gt" | "gte" | "lt" | "lte" | "between")[] = [
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
];

export const HAVING_OP_LABELS: Record<HavingOperator, string> = {
  gt: "大于",
  gte: "大于等于",
  lt: "小于",
  lte: "小于等于",
  eq: "等于",
  ne: "不等于",
  is_not_null: "有值",
  is_null: "为空",
};

export const CALC_OP_LABELS: Record<CalcOperator, string> = {
  "+": "相加（+）",
  "-": "差值（−）",
  "*": "相乘（×）",
  "/": "比率（÷）",
  pct_diff: "变化率（%）",
};

export const CALC_OP_SHORT_LABELS: Record<CalcOperator, string> = {
  "+": "求和",
  "-": "差值",
  "*": "乘积",
  "/": "比率",
  pct_diff: "变化率",
};

export const VISIBILITY_LABELS: Record<"private" | "shared", string> = {
  private: "仅自己",
  shared: "共享",
};

export function isEnumeratedOp(op: FilterOperator): op is "one_of" | "none_of" {
  return op === "one_of" || op === "none_of";
}

export function canAuthorAssets(principal: PrincipalDto | null | undefined): boolean {
  return principal !== null && principal !== undefined && principal.role !== "viewer";
}

export function canEditAsset(
  asset: { owner_id: string } | null | undefined,
  principal: PrincipalDto | null | undefined,
): boolean {
  if (!principal) return false;
  if (!asset) return principal.role !== "viewer";
  if (principal.role === "admin") return true;
  return principal.role === "analyst" && asset.owner_id === principal.userId;
}

export function columnKeyTitle(
  columns: readonly QueryColumn[],
  key: string,
  catalog: CatalogDto | undefined,
): string {
  const column = columns.find((item) => item.key === key);
  if (column) return columnDisplayTitle(column, catalog);
  const dimension = catalog?.dimensions.find((item) => item.id === key);
  if (dimension) return dimension.title;
  return "未命名列";
}

function normalizeAsciiSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "");
  return cleaned || fallback;
}

export function nextColumnKey(query: SemanticQuery, base: string, catalog?: CatalogDto): string {
  const stem = normalizeAsciiSlug(base, "col");
  const reserved = new Set<string>(["bucket_idx", ...query.columns.map((c) => c.key)]);
  for (const dimId of query.dimensions ?? []) {
    reserved.add(dimId);
    const labelCol = catalog?.dimensions.find((d) => d.id === dimId)?.entity_label;
    if (labelCol) reserved.add(labelCol);
  }
  let candidate = stem;
  let suffix = 2;
  while (reserved.has(candidate)) {
    candidate = `${stem}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function wavesForMetrics(
  catalog: CatalogDto | undefined,
  metricIds: readonly string[],
): Wave[] | undefined {
  if (!catalog) return undefined;
  if (metricIds.length === 0) {
    const observationSources = Object.values(catalog.time_context).filter(
      (ctx) => (ctx.occurrences?.length ?? 0) > 0,
    );
    if (observationSources.length === 1) {
      return sortWaves(observationSources[0].occurrences ?? []);
    }
    return undefined;
  }
  const sources = new Set<string>();
  for (const metricId of metricIds) {
    const domainId = catalog.measures.find((m) => m.id === metricId)?.domain;
    const sourceId = catalog.domains.find((d) => d.id === domainId)?.time_source;
    if (sourceId) sources.add(sourceId);
  }
  if (sources.size !== 1) return undefined;
  const sourceId = [...sources][0];
  const occurrences = catalog.time_context[sourceId]?.occurrences;
  return occurrences ? sortWaves(occurrences) : undefined;
}

export function sharedWavesFor(
  catalog: CatalogDto | undefined,
  query: SemanticQuery,
): Wave[] | undefined {
  const metricCols = query.columns.filter((col) => col.kind !== "calc");
  const inheriting = metricCols.filter((col) => col.kind !== "metric" || !col.time);
  const target = inheriting.length > 0 ? inheriting : metricCols;
  return wavesForMetrics(
    catalog,
    target.map((col) => col.metric),
  );
}

export function defaultCalcFormat(op: CalcOperator): ValueFormat {
  return op === "pct_diff" || op === "/" ? "percent" : "decimal";
}

function calcOperandTitle(
  columns: readonly QueryColumn[],
  operand: CalcOperand,
  catalog?: CatalogDto,
): string {
  return typeof operand === "string"
    ? columnKeyTitle(columns, operand, catalog)
    : String(operand.literal);
}

export function defaultCalcTitle(
  op: CalcOperator,
  left: CalcOperand,
  right: CalcOperand,
  columns: readonly QueryColumn[],
  catalog?: CatalogDto,
): string {
  const leftTitle = calcOperandTitle(columns, left, catalog);
  const rightTitle = calcOperandTitle(columns, right, catalog);
  return `${CALC_OP_SHORT_LABELS[op]}（${leftTitle}、${rightTitle}）`;
}

export function canonicalSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalSerialize).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalSerialize(item)}`).join(",")}}`;
}

export function isDraftDirty(draft: WorkbenchDraft, baseline: WorkbenchDraft): boolean {
  return canonicalSerialize(draft) !== canonicalSerialize(baseline);
}

export function isResultStale(query: SemanticQuery, runQuery: SemanticQuery | undefined): boolean {
  return runQuery !== undefined && canonicalSerialize(query) !== canonicalSerialize(runQuery);
}
