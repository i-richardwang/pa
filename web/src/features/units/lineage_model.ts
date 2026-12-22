const COLUMNS = ["数据源", "基础指标", "复合与派生指标", "官方视图", "引用看板"] as const;

export type LineageTarget = { kind: "source" | "metric" | "view" | "board"; id: string };
export type LineageNode = { key: string; title: string; column: number; target: LineageTarget };
export type LineageEdge = readonly [from: string, to: string];

type MetricLineage = {
  metric: { id: string; title: string };
  sources: readonly string[];
  upstream: readonly { unit_id: string; title: string; sources: readonly string[] }[];
  downstream: readonly { id: string; title: string }[];
  official_views: readonly { id: string; title: string }[];
  boards: readonly { id: string; title: string; official_views: readonly string[] }[];
};

/**
 * One metric with what it is computed from and what is built on it. A source an upstream metric
 * already reads is linked through that metric only, and a board is linked through the official
 * views that put the metric on it, falling back to the metric itself.
 */
export function metricLineage(
  lineage: MetricLineage,
  sources: readonly { id: string; title: string }[],
): { root: string; nodes: LineageNode[]; edges: LineageEdge[] } {
  const nodes = new Map<string, LineageNode>();
  const edges = new Map<string, LineageEdge>();
  const add = (kind: LineageTarget["kind"], id: string, title: string, column: number) => {
    const key = `${kind}:${id}`;
    nodes.set(key, { key, title, column, target: { kind, id } });
    return key;
  };
  const link = (from: string, to: string) => edges.set(`${from}>${to}`, [from, to]);
  const reads = (ids: readonly string[], metric: string) => {
    for (const id of ids) {
      const source = sources.find((s) => s.id === id);
      if (source) link(add("source", id, source.title, 0), metric);
    }
  };

  const { metric, upstream } = lineage;
  const root = add("metric", metric.id, metric.title, upstream.length ? 2 : 1);
  reads(
    lineage.sources.filter((id) => !upstream.some((m) => m.sources.includes(id))),
    root,
  );
  for (const m of upstream) {
    const key = add("metric", m.unit_id, m.title, 1);
    reads(m.sources, key);
    link(key, root);
  }
  for (const m of lineage.downstream) link(root, add("metric", m.id, m.title, 2));
  for (const view of lineage.official_views) link(root, add("view", view.id, view.title, 3));
  for (const board of lineage.boards) {
    const key = add("board", board.id, board.title, 4);
    const through = board.official_views.filter((id) => nodes.has(`view:${id}`));
    for (const id of through) link(`view:${id}`, key);
    if (through.length === 0) link(root, key);
  }
  return { root, nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** Everything upstream and downstream of `key`, itself included. */
export function lineageOf(key: string, edges: readonly LineageEdge[]): Set<string> {
  const reached = new Set([key]);
  for (const end of [0, 1] as const) {
    const pending = [key];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      for (const edge of edges) {
        const next = edge[1 - end]!;
        if (edge[end] === node && !reached.has(next)) {
          reached.add(next);
          pending.push(next);
        }
      }
    }
  }
  return reached;
}

/**
 * Rows of every column, ordered by the mean row of each node's neighbours in the other columns:
 * connected nodes end up level with each other, so fewer edges cross. One sweep out and one back.
 */
function orderRows(
  nodes: readonly LineageNode[],
  edges: readonly LineageEdge[],
): Map<string, number> {
  const columns = COLUMNS.map((_, column) => nodes.filter((n) => n.column === column));
  const columnOf = new Map(nodes.map((n) => [n.key, n.column]));
  const row = new Map(columns.flatMap((column) => column.map((n, i) => [n.key, i] as const)));
  for (const column of [...columns, ...[...columns].reverse()]) {
    const weight = new Map(
      column.map((node) => {
        const rows = edges
          .flatMap(([from, to]) => (from === node.key ? [to] : to === node.key ? [from] : []))
          .filter((key) => columnOf.get(key) !== node.column)
          .map((key) => row.get(key)!);
        const mean = rows.reduce((sum, r) => sum + r, 0) / rows.length;
        return [node.key, rows.length ? mean : row.get(node.key)!] as const;
      }),
    );
    column.sort((a, b) => weight.get(a.key)! - weight.get(b.key)!);
    for (const [i, node] of column.entries()) row.set(node.key, i);
  }
  return row;
}

export const LINEAGE_BOX = { width: 152, height: 32 };
const GAP = 48;
const PITCH = 40;
const HEADER = 28;
const LANE = 8;
const BEND = 6;

/**
 * Pixel geometry of the graph. Only columns holding nodes take room, each centred on the tallest.
 * An edge between neighbouring columns is a curve. Edges that skip columns travel above the nodes,
 * each pair of columns in a corridor lane of its own, so no edge runs behind a node of a column it
 * skips. Edges within a column turn back inside a channel at its right, which every other edge
 * leaving that column crosses straight before it bends.
 */
export function layoutLineage(
  nodes: readonly LineageNode[],
  edges: readonly LineageEdge[],
): {
  width: number;
  height: number;
  columns: { label: string; x: number }[];
  position: Map<string, { x: number; y: number }>;
  paths: { from: string; to: string; d: string }[];
} {
  const row = orderRows(nodes, edges);
  const columnOf = new Map(nodes.map((n) => [n.key, n.column]));
  const placed = edges.filter(([from, to]) => columnOf.has(from) && columnOf.has(to));
  const columns = COLUMNS.flatMap((label, column) => {
    const size = nodes.filter((n) => n.column === column).length;
    const loops = placed.some((edge) => edge.every((key) => columnOf.get(key) === column));
    return size ? [{ label, column, size, channel: loops ? 2 * LANE : 0, x: 0 }] : [];
  });
  let width = 0;
  for (const column of columns) {
    column.x = width;
    width += LINEAGE_BOX.width + column.channel + GAP;
  }
  const last = columns.at(-1);
  const rankOf = (key: string) => columns.findIndex((c) => c.column === columnOf.get(key));
  const span = ([from, to]: LineageEdge) => rankOf(to) - rankOf(from);
  const hop = ([from, to]: LineageEdge) => `${rankOf(from)}>${rankOf(to)}`;
  const lanes = [...new Set(placed.filter((edge) => span(edge) > 1).map(hop))].sort();
  const top = HEADER + lanes.length * LANE + (lanes.length ? LANE : 0);
  const tallest = Math.max(...columns.map((c) => c.size), 1);
  const position = new Map(
    nodes.map((n) => {
      const { x, size } = columns[rankOf(n.key)]!;
      return [n.key, { x, y: top + (row.get(n.key)! + (tallest - size) / 2) * PITCH }];
    }),
  );

  const paths = placed.map((edge) => {
    const [from, to] = edge;
    const a = position.get(from)!;
    const b = position.get(to)!;
    const x1 = a.x + LINEAGE_BOX.width;
    const y1 = a.y + LINEAGE_BOX.height / 2;
    const y2 = b.y + LINEAGE_BOX.height / 2;
    if (span(edge) === 0) {
      const trunk = x1 + LANE;
      const turn = y2 > y1 ? BEND : -BEND;
      const d = [
        `M${x1} ${y1} H${trunk - BEND} Q${trunk} ${y1},${trunk} ${y1 + turn}`,
        `V${y2 - turn} Q${trunk} ${y2},${trunk - BEND} ${y2} H${x1}`,
      ].join(" ");
      return { from, to, d };
    }
    const start = x1 + columns[rankOf(from)]!.channel;
    if (span(edge) === 1) {
      const bend = GAP / 2;
      const curve = `C${start + bend} ${y1},${b.x - bend} ${y2},${b.x} ${y2}`;
      return { from, to, d: `M${x1} ${y1} H${start} ${curve}` };
    }
    const lane = lanes.indexOf(hop(edge));
    const y = HEADER + lane * LANE;
    const out = start + LANE + lane * BEND;
    const back = b.x - LANE - lane * BEND;
    const d = [
      `M${x1} ${y1} H${out - BEND} Q${out} ${y1},${out} ${y1 - BEND}`,
      `V${y + BEND} Q${out} ${y},${out + BEND} ${y}`,
      `H${back - BEND} Q${back} ${y},${back} ${y + BEND}`,
      `V${y2 - BEND} Q${back} ${y2},${back + BEND} ${y2} H${b.x}`,
    ].join(" ");
    return { from, to, d };
  });

  return {
    width: last ? last.x + LINEAGE_BOX.width + last.channel : 0,
    height: top + tallest * PITCH,
    columns: columns.map(({ label, x }) => ({ label, x })),
    position,
    paths,
  };
}
