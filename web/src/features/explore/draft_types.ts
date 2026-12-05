import {
  buildStructureTitle,
  type CatalogDto,
  type OrgSelection,
  type Presentation,
  type PrincipalDto,
  type SemanticQuery,
  type ValueFormat,
  type Wave,
} from "@pa/semantic";

export type QueryColumn = SemanticQuery["columns"][number];
export type MetricColumn = Extract<QueryColumn, { kind: "metric" }>;
export type PercentOfTotalColumn = Extract<QueryColumn, { kind: "percent_of_total" }>;
export type CalcColumn = Extract<QueryColumn, { kind: "calc" }>;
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

export const DEFAULT_DRAFT_NAME = "未命名探索";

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

export function metricDisplayTitle(catalog: CatalogDto | undefined, metricId: string): string {
  return catalog?.measures.find((measure) => measure.id === metricId)?.title ?? "指标";
}

export function dimensionDisplayTitle(catalog: CatalogDto | undefined, dimId: string): string {
  return catalog?.dimensions.find((dimension) => dimension.id === dimId)?.title ?? "维度";
}

export function columnDisplayTitle(column: QueryColumn, catalog: CatalogDto | undefined): string {
  if (column.title?.trim()) return column.title.trim();
  if (column.kind === "metric") return metricDisplayTitle(catalog, column.metric);
  if (column.kind === "percent_of_total") {
    return `${metricDisplayTitle(catalog, column.metric)}占比`;
  }
  return "计算列";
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

export function sortWaves(waves: readonly Wave[]): Wave[] {
  return [...waves].sort(
    (left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id),
  );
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

export function allObservationWaves(catalog: CatalogDto | undefined): Wave[] {
  if (!catalog) return [];
  const seen = new Map<string, Wave>();
  for (const ctx of Object.values(catalog.time_context)) {
    for (const wave of ctx.occurrences ?? []) {
      if (!seen.has(wave.id)) seen.set(wave.id, wave);
    }
  }
  return sortWaves([...seen.values()]);
}

export function defaultCalcFormat(op: CalcOperator): ValueFormat {
  return op === "pct_diff" || op === "/" ? "percent" : "decimal";
}

export function defaultCalcTitle(
  op: CalcOperator,
  leftKey: string,
  rightKey: string,
  columns: readonly QueryColumn[],
  catalog?: CatalogDto,
): string {
  const leftTitle = columnKeyTitle(columns, leftKey, catalog);
  const rightTitle = columnKeyTitle(columns, rightKey, catalog);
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

export function isResultStale(
  query: SemanticQuery,
  runQuery: SemanticQuery | undefined,
  orgFilter?: OrgSelection,
  runOrgFilter?: OrgSelection,
): boolean {
  if (!runQuery) return false;
  return (
    canonicalSerialize(query) !== canonicalSerialize(runQuery) ||
    canonicalSerialize(orgFilter ?? null) !== canonicalSerialize(runOrgFilter ?? null)
  );
}

export function buildQuerySummaryTitle(query: SemanticQuery, catalog?: CatalogDto): string {
  if (query.columns.length === 0) return DEFAULT_DRAFT_NAME;
  const cols = [
    ...(query.dimensions ?? []).map((dimId) => ({
      key: dimId,
      title: dimensionDisplayTitle(catalog, dimId),
      role: "dimension",
    })),
    ...query.columns.map((col) => ({
      key: col.key,
      title: columnDisplayTitle(col, catalog),
      role: "measure",
      ...("metric" in col ? { metric: col.metric } : {}),
      provenance: { kind: col.kind },
    })),
  ];
  const hasMultiPeriod =
    ("grain" in query.time && query.time.grain !== undefined && query.time.grain !== "total") ||
    (query.time.kind === "observation" &&
      (query.time.selection.kind === "trend" ||
        query.time.selection.kind === "last_n" ||
        (query.time.selection.kind === "occurrences" && query.time.selection.ids.length > 1)));
  return (
    buildStructureTitle({
      columns: cols,
      dimensions: query.dimensions ?? [],
      hasTime: hasMultiPeriod,
    }) || DEFAULT_DRAFT_NAME
  );
}
