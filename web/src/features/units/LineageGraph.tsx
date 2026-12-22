import { type ReactElement, useMemo, useState } from "react";
import {
  LINEAGE_BOX,
  type LineageEdge,
  type LineageNode,
  type LineageTarget,
  layoutLineage,
  lineageOf,
} from "./lineage_model";

/**
 * Hovering or focusing a node lights up everything it depends on and everything built on it; the
 * trace ends with the graph it was drawn on.
 */
export function LineageGraph({
  root,
  nodes,
  edges,
  onOpen,
}: {
  root: string;
  nodes: readonly LineageNode[];
  edges: readonly LineageEdge[];
  onOpen: (target: LineageTarget) => void;
}): ReactElement {
  const [traced, setTraced] = useState<{ nodes: readonly LineageNode[]; key: string }>();
  const active = traced?.nodes === nodes ? traced.key : undefined;
  const layout = useMemo(() => layoutLineage(nodes, edges), [nodes, edges]);
  const lit = useMemo(() => (active ? lineageOf(active, edges) : undefined), [active, edges]);
  const litPaths = layout.paths.filter((path) => lit?.has(path.from) && lit.has(path.to));
  return (
    <div className="overflow-x-auto rounded-xl bg-surface-secondary p-3">
      <svg
        aria-label="指标血缘图"
        className="overflow-visible"
        height={layout.height}
        width={layout.width}
      >
        <title>指标血缘图</title>
        {layout.columns.map(({ label, x }) => (
          <text className="fill-current text-secondary" fontSize={11} key={label} x={x} y={14}>
            {label}
          </text>
        ))}
        <g className="text-primary" fill="none" opacity={lit ? 0.12 : 0.3} strokeWidth={1.5}>
          {layout.paths.map((path) => (
            <path d={path.d} key={`${path.from}>${path.to}`} stroke="currentColor" />
          ))}
        </g>
        <g className="text-interactive-base" fill="none" strokeWidth={1.5}>
          {litPaths.map((path) => (
            <path d={path.d} key={`${path.from}>${path.to}`} stroke="currentColor" />
          ))}
        </g>
        {nodes.map((node) => {
          const at = layout.position.get(node.key);
          if (!at) return null;
          return (
            <foreignObject
              className="overflow-visible"
              height={LINEAGE_BOX.height}
              key={node.key}
              width={LINEAGE_BOX.width}
              {...at}
            >
              <button
                aria-current={node.key === root ? "true" : undefined}
                className={
                  "pa-focus h-full w-full cursor-pointer truncate rounded-lg border border-trans-10 bg-surface-primary px-2 text-2xs text-primary transition-opacity hover:border-interactive-base aria-[current=true]:border-interactive-base aria-[current=true]:font-medium " +
                  (lit && !lit.has(node.key) ? "opacity-40" : "")
                }
                onBlur={() => setTraced(undefined)}
                onClick={() => onOpen(node.target)}
                onFocus={() => setTraced({ nodes, key: node.key })}
                onMouseEnter={() => setTraced({ nodes, key: node.key })}
                onMouseLeave={() => setTraced(undefined)}
                title={node.title}
                type="button"
              >
                {node.title}
              </button>
            </foreignObject>
          );
        })}
      </svg>
    </div>
  );
}
