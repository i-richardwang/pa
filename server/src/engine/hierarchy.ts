import type { CubeFilterCondition, CubeQuery, CubeView } from "../ports/cube_gateway.js";
import { completeHierarchyDimensions } from "../semantic_core/hierarchy_completion.js";

const isCondition = (f: unknown): f is CubeFilterCondition =>
  typeof f === "object" && f !== null && "member" in f;

export interface CompletedQuery {
  query: CubeQuery;
  added: { member: string; children: string[] }[];
}

export function completeWithChains(
  query: CubeQuery,
  chains: string[][],
  options: { filtersReferenceHierarchy?: boolean } = {},
): CompletedQuery {
  const dims = query.dimensions ?? [];
  const conditions = (query.filters ?? []).filter(isCondition).map((filter) => ({
    member: filter.member,
    includes: filter.operator === "equals",
    values: filter.values,
  }));
  const { dimensions, added } = completeHierarchyDimensions(dims, conditions, chains, options);
  if (!added.length) return { query, added };
  return { query: { ...query, dimensions }, added };
}

export function completeHierarchy(query: CubeQuery, views: CubeView[]): CompletedQuery {
  const chains = views.flatMap((v) => v.hierarchies ?? []).map((h) => h.levels);
  return completeWithChains(query, chains);
}

// grouping set 仅补全分组维度本身，不因筛选条件把已移除的上级维度加回分组。
export function completeGroupingSetHierarchy(query: CubeQuery, views: CubeView[]): CompletedQuery {
  const chains = views
    .flatMap((view) => view.hierarchies ?? [])
    .map((hierarchy) => hierarchy.levels);
  return completeWithChains(query, chains, { filtersReferenceHierarchy: false });
}
