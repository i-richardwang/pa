import { metricKey } from "./units_model";

const COLUMNS = ["数据源", "基础指标", "衍生指标", "官方视图", "看板"] as const;

type LineageTarget =
  | { kind: "metric"; id: string; version?: string }
  | { kind: "source" | "view" | "board"; id: string };
export type LineageNode = { key: string; title: string; column: number; target: LineageTarget };
export type LineageEdge = readonly [from: string, to: string];

type MetricNode = { id: string; version?: string; title: string };
type MetricLineage = {
  metric: MetricNode;
  /** Its own steps, which name the sources it reads itself. */
  recipe: { steps: readonly { op: string; source?: string }[] };
  /**
   * The metrics it runs, which is where its numbers come from; where it was derived from is not.
   * `sources`: everything behind one, read by it or by what it calls in turn.
   */
  calls: readonly {
    unit_id: string;
    version?: string;
    title: string;
    sources: readonly string[];
  }[];
  downstream: readonly MetricNode[];
  official_views: readonly { id: string; title: string }[];
  boards: readonly { id: string; title: string; official_views: readonly string[] }[];
};

/**
 * One metric with what it is computed from and what is built on it. A source is linked to whoever
 * reads it, so one the metric reads itself has an edge to it even where a metric it calls reads the
 * same. A board is linked through the official views that put the metric on it, falling back to the
 * metric itself.
 */
export function metricLineage(
  lineage: MetricLineage,
  sources: readonly { id: string; title: string }[],
): { root: string; nodes: LineageNode[]; edges: LineageEdge[] } {
  const nodes = new Map<string, LineageNode>();
  const edges = new Map<string, LineageEdge>();
  const put = (key: string, title: string, column: number, target: LineageTarget) => {
    nodes.set(key, { key, title, column, target });
    return key;
  };
  const add = (kind: "source" | "view" | "board", id: string, title: string, column: number) =>
    put(`${kind}:${id}`, title, column, { kind, id });
  const addMetric = ({ id, version, title }: MetricNode, column: number) =>
    put(metricKey(id, version), title, column, { kind: "metric", id, version });
  const link = (from: string, to: string) => edges.set(`${from}>${to}`, [from, to]);
  const reads = (ids: readonly string[], metric: string) => {
    for (const id of ids) {
      const source = sources.find((s) => s.id === id);
      if (source) link(add("source", id, source.title, 0), metric);
    }
  };

  const { metric, recipe, calls } = lineage;
  const root = addMetric(metric, calls.length ? 2 : 1);
  reads(
    recipe.steps.flatMap(({ source }) => source ?? []),
    root,
  );
  for (const m of calls) {
    const key = addMetric({ ...m, id: m.unit_id }, 1);
    reads(m.sources, key);
    link(key, root);
  }
  for (const m of lineage.downstream) link(root, addMetric(m, 2));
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

const BOX = { height: 28, padding: 8, border: 1, narrowest: 64, widest: 240 };
const GAP = 24;
const PITCH = 36;
const HEADER = 28;
const LANE = 7;
const BEND = 6;

const FULL_WIDTH = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60\u3000-\u303f]/;

/** Width of a title at 12px, on the generous side so that it is not cut. */
function textWidth(title: string): number {
  let width = 0;
  for (const char of title) width += FULL_WIDTH.test(char) ? 12 : /[\s·.]/.test(char) ? 4 : 7.5;
  return width;
}

type Placed = { x: number; y: number; width: number; height: number };

/**
 * Pixel geometry of the graph. Only columns holding nodes take room, each as wide as its longest
 * title. They share a top edge, so the metric is in view beside a column too long to be.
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
  position: Map<string, Placed>;
  paths: { from: string; to: string; d: string }[];
} {
  const row = orderRows(nodes, edges);
  const columnOf = new Map(nodes.map((n) => [n.key, n.column]));
  const placed = edges.filter(([from, to]) => columnOf.has(from) && columnOf.has(to));
  const columns = COLUMNS.flatMap((label, column) => {
    const members = nodes.filter((n) => n.column === column);
    if (!members.length) return [];
    const loops = placed.some((edge) => edge.every((key) => columnOf.get(key) === column));
    const text = Math.max(...members.map((n) => textWidth(n.title)), textWidth(label));
    const box = Math.ceil(text) + 2 * (BOX.padding + BOX.border);
    const width = Math.min(Math.max(box, BOX.narrowest), BOX.widest);
    return [{ label, column, size: members.length, width, channel: loops ? 2 * LANE : 0, x: 0 }];
  });
  let end = 0;
  for (const column of columns) {
    column.x = end;
    end += column.width + column.channel + GAP;
  }
  const last = columns.at(-1);
  const rankOf = (key: string) => columns.findIndex((c) => c.column === columnOf.get(key));
  const span = ([from, to]: LineageEdge) => rankOf(to) - rankOf(from);
  const hop = ([from, to]: LineageEdge) => `${rankOf(from)}>${rankOf(to)}`;
  const lanes = [...new Set(placed.filter((edge) => span(edge) > 1).map(hop))].sort();
  const top = HEADER + lanes.length * LANE + (lanes.length ? LANE : 0);
  const tallest = Math.max(...columns.map((c) => c.size), 1);
  const position = new Map(
    nodes.map((n): [string, Placed] => {
      const { x, width } = columns[rankOf(n.key)]!;
      const y = top + row.get(n.key)! * PITCH;
      return [n.key, { x, y, width, height: BOX.height }];
    }),
  );

  const paths = placed.map((edge) => {
    const [from, to] = edge;
    const a = position.get(from)!;
    const b = position.get(to)!;
    const x1 = a.x + a.width;
    const y1 = a.y + a.height / 2;
    const y2 = b.y + b.height / 2;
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
    width: last ? last.x + last.width + last.channel : 0,
    height: top + tallest * PITCH - (PITCH - BOX.height),
    columns: columns.map(({ label, x }) => ({ label, x })),
    position,
    paths,
  };
}
