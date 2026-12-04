import type { CubeQuery, CubeView } from "../ports/cube_gateway.js";

export function sortByValueOrder<T extends Record<string, unknown>>(
  data: T[],
  query: CubeQuery,
  orderOf: Map<string, string[]>,
): T[] {
  if (query.order?.length) return data;
  const dims = (query.dimensions ?? []).filter((d) => data.length && d in data[0]);
  const declared = dims.filter((d) => orderOf.has(d));
  if (!declared.length) return data;

  const rankOf = dims.map((d) => {
    const rank = new Map<string, number>();
    const listed = orderOf.get(d);
    listed?.forEach((v, i) => {
      rank.set(v, i);
    });
    const base = listed?.length ?? 0;
    for (const row of data) {
      const v = String(row[d] ?? "");
      if (!rank.has(v)) rank.set(v, base + rank.size);
    }
    return rank;
  });

  return data
    .map((row, i) => ({ row, i }))
    .sort((a, b) => {
      for (let k = 0; k < dims.length; k += 1) {
        const ra = rankOf[k].get(String(a.row[dims[k]] ?? "")) ?? 0;
        const rb = rankOf[k].get(String(b.row[dims[k]] ?? "")) ?? 0;
        if (ra !== rb) return ra - rb;
      }
      return a.i - b.i;
    })
    .map((x) => x.row);
}

function valueOrderMap(views: CubeView[]): Map<string, string[]> {
  const entries = views.flatMap((v) =>
    v.dimensions
      .filter((d) => Array.isArray(d.meta?.value_order))
      .map((d): [string, string[]] => [d.name, (d.meta!.value_order as unknown[]).map(String)]),
  );
  return new Map(entries);
}

export function applyValueOrder<T extends Record<string, unknown>>(
  data: T[],
  query: CubeQuery,
  views: CubeView[],
): T[] {
  return sortByValueOrder(data, query, valueOrderMap(views));
}
