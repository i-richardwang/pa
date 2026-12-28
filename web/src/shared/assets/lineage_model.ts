import type { MetricInspection, WorkspaceSource } from "@pa/server/console-protocol";
import { metricKey, type AssetPage } from "./units_model";

export type Target = AssetPage | { kind: "board"; id: string; title: string };
type Role = "source" | "upstream" | "current" | "downstream" | "view" | "board";
export type LineageNode = { key: string; role: Role; target: Target };
type Edge = { from: string; to: string };
export type Lineage = { columns: LineageNode[][]; edges: Edge[] };

type Inspection = Pick<
  MetricInspection,
  "metric" | "recipe" | "calls" | "downstream" | "official_views" | "boards"
>;

/** Only draw relationships attested by this inspection. Derivation alone is not a calculation. */
export function metricLineage(
  d: Inspection,
  sources: readonly Pick<WorkspaceSource, "id" | "title">[],
): Lineage {
  const nodes = new Map<string, LineageNode>();
  const edges = new Map<string, Edge>();
  function put(role: Role, target: Target) {
    const key =
      target.kind === "metric"
        ? metricKey(target.id, target.version)
        : `${target.kind}:${target.id}`;
    if (!nodes.has(key)) nodes.set(key, { key, role, target });
    return key;
  }
  function link(from: string, to: string) {
    edges.set(JSON.stringify([from, to]), { from, to });
  }
  const available = new Map(sources.map((s) => [s.id, s.title]));
  function read(id: string, by: string) {
    const title = available.get(id);
    if (title) link(put("source", { kind: "source", id, title }), by);
  }

  const metric = (
    role: Role,
    { id, title, version }: { id: string; title: string; version?: string },
  ) => put(role, { kind: "metric", id, title, version });
  const current = metric("current", d.metric);
  for (const call of d.calls) {
    const key = metric("upstream", { id: call.unit_id, title: call.title, version: call.version });
    for (const id of call.sources) read(id, key);
    link(key, current);
  }
  for (const step of d.recipe.steps) if ("source" in step) read(step.source, current);
  for (const other of d.downstream) link(current, metric("downstream", other));
  // Keep views on the same board together. Unused views retain their catalog order.
  const views = new Map(d.official_views.map((v) => [v.id, v.title]));
  const order = new Set([...d.boards.flatMap((b) => b.official_views), ...views.keys()]);
  for (const id of order) {
    const title = views.get(id);
    if (title !== undefined) link(current, put("view", { kind: "view", id, title }));
  }
  for (const { id, title, official_views } of d.boards) {
    const board = put("board", { kind: "board", id, title });
    const via = official_views.map((id) => `view:${id}`).filter((key) => nodes.has(key));
    if (!via.length) link(current, board);
    for (const view of via) link(view, board);
  }

  const all = [...nodes.values()];
  const groups = (roles: Role[]) => all.filter((n) => roles.includes(n.role));
  const columns = [
    groups(["source"]),
    groups(["upstream"]),
    groups(["current"]),
    groups(["downstream", "view"]),
    groups(["board"]),
  ];
  return { columns: columns.filter((c) => c.length), edges: [...edges.values()] };
}

/** Trace each direction separately so siblings sharing a source or a board stay independent. */
export function traceLineage(key: string, edges: readonly Edge[]) {
  const reached = new Set([key]);
  for (const [start, end] of [
    ["from", "to"],
    ["to", "from"],
  ] as const) {
    const pending = [key];
    while (pending.length) {
      const here = pending.pop();
      for (const edge of edges) {
        if (edge[start] !== here || reached.has(edge[end])) continue;
        reached.add(edge[end]);
        pending.push(edge[end]);
      }
    }
  }
  return reached;
}
