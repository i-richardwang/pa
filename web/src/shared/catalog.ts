import type { ParamDef } from "@pa/kernel/protocol";
import type {
  OfficialViewSummary,
  WorkspaceSource,
  WorkspaceUnit,
} from "@pa/server/console-protocol";

import { matches } from "#/lib/search";
export { matches, matchedDescription } from "#/lib/search";

export function duplicateTitles(items: readonly { title: string }[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { title } of items) {
    if (seen.has(title)) repeated.add(title);
    seen.add(title);
  }
  return repeated;
}

export function filterMetrics<T extends WorkspaceUnit>(units: readonly T[], keyword: string) {
  return units.filter((unit) =>
    matches(keyword, unit.title, unit.id, unit.domain, unit.description),
  );
}

export function filterOfficialViews(views: readonly OfficialViewSummary[], keyword: string) {
  return views.filter((view) =>
    matches(keyword, view.title, view.id, view.domain, view.description),
  );
}

export function groupByDomain<T extends { domain?: string }>(
  items: readonly T[],
): { domain: string; items: T[] }[] {
  const order: string[] = [];
  const map = new Map<string, T[]>();
  for (const item of items) {
    const domain = item.domain?.trim() || "其他";
    const list = map.get(domain);
    if (list) list.push(item);
    else {
      order.push(domain);
      map.set(domain, [item]);
    }
  }
  return order.map((domain) => ({ domain, items: map.get(domain)! }));
}

/** Human-readable Chinese title of a source ID from workspace metadata. */
export function resolveSourceTitle(sourceId: string, sources: readonly WorkspaceSource[]): string {
  return sources.find((s) => s.id === sourceId)?.title ?? sourceId;
}

/** Human-readable Chinese title of a column key across visible workspace sources. */
export function resolveDimensionTitle(
  columnKey: string,
  sources: readonly WorkspaceSource[],
): string {
  for (const source of sources) {
    const col = source.columns.find((c) => c.name === columnKey);
    if (col) return col.title;
  }
  return columnKey;
}

/** What a parameter stands at when nobody sets it. */
export function formatParamDefault(param: ParamDef, value: unknown = param.default): string {
  if (value === undefined) return "必填";
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) return value.join("、");
  return String(value);
}
