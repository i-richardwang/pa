import { useCallback, useMemo, useState } from "react";
import { ReactFlow, Position, type Node, type Edge } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import type { createCatalogService } from "../../server/src/core/catalog_service.ts";
import { type Catalog, useResource } from "./api.ts";
import { memberLink } from "./terms.tsx";
import { ErrorText } from "./ui.tsx";

type MapData = ReturnType<ReturnType<typeof createCatalogService>["getCapabilityMap"]>;
function graph(map: MapData) {
  const nodes: Node<{ label: string; members: string[] }>[] = [],
    edges: Edge[] = [];
  for (const [lane, key] of (["dimension_groups", "datasets", "domains"] as const).entries()) {
    for (const [i, item] of map[key].entries()) {
      nodes.push({
        id: `${key}/${item.id}`,
        position: { x: lane * 250, y: i * 76 },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        data: {
          label: item.title,
          members: "members" in item ? item.members : [...item.dimensions, ...item.measures],
        },
        ariaLabel: item.title,
      });
    }
  }
  function connect(source: string, target: string) {
    edges.push({ id: `${source}-${target}`, source, target });
  }
  for (const ds of map.datasets) {
    for (const g of map.dimension_groups)
      if (g.members.some((id) => ds.dimensions.includes(id)))
        connect(`dimension_groups/${g.id}`, `datasets/${ds.id}`);
    for (const g of map.domains)
      if (g.members.some((id) => ds.measures.includes(id)))
        connect(`datasets/${ds.id}`, `domains/${g.id}`);
  }
  return { nodes, edges };
}
function Graph({ map, cat }: { map: MapData; cat: Catalog }) {
  const [id, setId] = useState("");
  const { nodes, edges } = useMemo(() => graph(map), [map]);
  const selected = nodes.find((n) => n.id === id);
  const selectNode = useCallback(({ nodes }: { nodes: Node[] }) => setId(nodes[0]?.id ?? ""), []);
  const marked = useMemo(
    () =>
      edges.map((e) => ({
        ...e,
        style: {
          stroke: e.source === id || e.target === id ? "var(--pa-accent)" : "var(--pa-line-strong)",
          strokeWidth: e.source === id || e.target === id ? 3 : 1,
        },
      })),
    [edges, id],
  );
  return (
    <section className="governance-section">
      <div className="map-lanes">
        <b>维度组</b>
        <b>数据集</b>
        <b>指标域</b>
      </div>
      <div className="capability-map">
        <ReactFlow
          defaultNodes={nodes}
          edges={marked}
          fitView
          minZoom={0.1}
          nodesDraggable={false}
          nodesConnectable={false}
          edgesFocusable={false}
          deleteKeyCode={null}
          onSelectionChange={selectNode}
        />
      </div>
      {selected ? (
        <article className="profile-panel">
          <h2>{selected.data.label}</h2>
          <div className="actions">
            {selected.data.members.map((id) => (
              <a key={id} className="badge" href={memberLink(cat, id)}>
                {[...cat.measures, ...cat.dimensions].find((m) => m.id === id)?.title ?? id}
              </a>
            ))}
          </div>
        </article>
      ) : (
        <p className="muted">选择节点查看关联成员。</p>
      )}
    </section>
  );
}
export function CapabilityMap({ cat }: { cat: Catalog }) {
  const map = useResource<MapData>("/api/catalog/capability-map");
  return map.data ? <Graph map={map.data} cat={cat} /> : <ErrorText error={map.error} />;
}
