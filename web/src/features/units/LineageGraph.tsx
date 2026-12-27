import { type ReactElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ScrollArea } from "#/ui/index";
import { type LineageEdge, type LineageNode, layoutLineage, lineageOf } from "./lineage_model";

/** Side padding of the graph, which keeps it in line with the text around its wider scroller. */
const INSET = 24;

/**
 * Hovering or focusing a node lights up everything it depends on and everything built on it; the
 * trace ends with the graph it was drawn on. A graph wider than the panel scrolls, and starts from
 * the sources unless its own metric would be out of view there.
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
  onOpen: (node: LineageNode) => void;
}): ReactElement {
  const [traced, setTraced] = useState<{ nodes: readonly LineageNode[]; key: string }>();
  const scroller = useRef<HTMLDivElement>(null);
  const active = traced?.nodes === nodes ? traced.key : undefined;
  const layout = useMemo(() => layoutLineage(nodes, edges), [nodes, edges]);
  const lit = useMemo(() => (active ? lineageOf(active, edges) : undefined), [active, edges]);
  const litPaths = layout.paths.filter((path) => lit?.has(path.from) && lit.has(path.to));
  const home = layout.position.get(root);
  const rightEdge = home && home.x + home.width + 2 * INSET;

  useLayoutEffect(() => {
    const box = scroller.current?.querySelector("[data-slot=scroll-area-viewport]");
    if (box && rightEdge !== undefined) box.scrollLeft = rightEdge - box.clientWidth;
  }, [rightEdge]);

  return (
    <ScrollArea
      clampContentMinWidth={false}
      className="-mx-6 h-auto w-auto"
      ref={scroller}
      scrollFade
    >
      <div className="w-max px-6 pb-2">
        <svg
          aria-label="上下游关系图"
          className="block overflow-visible"
          height={layout.height}
          width={layout.width}
        >
          <title>上下游关系图</title>
          {layout.columns.map(({ label, x }) => (
            <text className="fill-current text-tertiary" fontSize={12} key={label} x={x} y={12}>
              {label}
            </text>
          ))}
          <g
            className="text-primary"
            fill="none"
            opacity={lit ? 0.08 : 0.2}
            transform="translate(0.5 0.5)"
          >
            {layout.paths.map((path) => (
              <path d={path.d} key={`${path.from}>${path.to}`} stroke="currentColor" />
            ))}
          </g>
          <g className="text-interactive-base" fill="none" transform="translate(0.5 0.5)">
            {litPaths.map((path) => (
              <path d={path.d} key={`${path.from}>${path.to}`} stroke="currentColor" />
            ))}
          </g>
          {nodes.map((node) => {
            const at = layout.position.get(node.key);
            if (!at) return null;
            return (
              <foreignObject className="overflow-visible" key={node.key} {...at}>
                <button
                  aria-current={node.key === root ? "true" : undefined}
                  className={
                    "pa-focus block h-full w-full cursor-pointer truncate rounded-lg border border-hairline-strong bg-raised px-2 text-left text-2xs text-primary transition-[opacity,border-color] hover:border-interactive-base aria-[current=true]:border-surface-inverse aria-[current=true]:bg-surface-inverse aria-[current=true]:font-book aria-[current=true]:text-inverse motion-reduce:transition-none " +
                    (lit && !lit.has(node.key) ? "opacity-40" : "")
                  }
                  onBlur={() => setTraced(undefined)}
                  onClick={() => onOpen(node)}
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
    </ScrollArea>
  );
}
