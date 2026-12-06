import {
  buildStructureTitle,
  type CatalogDto,
  type QueryRunListItemDto,
  type SemanticQuery,
} from "@pa/semantic";

type QueryColumn = SemanticQuery["columns"][number];

export const DEFAULT_DRAFT_NAME = "未命名探索";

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

function buildQuerySummaryTitle(query: SemanticQuery, catalog?: CatalogDto): string {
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

export function queryRunTitle(
  query: SemanticQuery,
  title: string | null | undefined,
  catalog?: CatalogDto,
): string {
  return title?.trim() || buildQuerySummaryTitle(query, catalog);
}

export const QUERY_RUN_SOURCE_LABELS: Record<QueryRunListItemDto["source"], string> = {
  explore: "探索",
  mcp: "MCP",
  report: "报告",
  board: "看板",
};
