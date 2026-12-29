import { referenceVersion } from "@pa/kernel/protocol";
import type { MetricInspection, WorkspaceSource } from "@pa/server/console-protocol";
import {
  Database,
  ChartNoAxesColumn,
  LayoutDashboard,
  Maximize2,
  Waypoints,
  ArrowDownLeft,
  ArrowUpRight,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  DialogRoot,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  SheetSection,
} from "#/ui/index";
import {
  type Lineage,
  type LineageNode,
  metricLineage,
  traceLineage,
  type Target,
} from "./lineage_model";
import type { PageProps } from "./asset_page";

const roles = {
  source: ["数据源", Database],
  upstream: ["上游指标", ArrowDownLeft],
  current: ["当前指标", Waypoints],
  downstream: ["下游指标", ArrowUpRight],
  view: ["官方视图", ChartNoAxesColumn],
  board: ["看板", LayoutDashboard],
} as const;

// Compact readers stack the columns. Alternate sides to separate incoming and outgoing paths.
const direction = [
  "",
  "",
  "@min-[308px]:flex-row @min-[480px]:gap-14",
  "@min-[398px]:flex-row @min-[540px]:gap-12",
  "@min-[504px]:flex-row @min-[680px]:gap-11",
  "@min-[610px]:flex-row @min-[860px]:gap-11",
];
type Point = {
  current: boolean;
  left: number;
  right: number;
  y: number;
  column: number;
  rail: number;
};
function connector(a: Point, b: Point, stacked: boolean) {
  const skip = b.column - a.column > 1;
  if (stacked) {
    const side = a.column % 2 ? -1 : 1;
    const x = side === 1 ? a.right : a.left;
    const rail = x + side * (skip ? 26 : a.rail);
    return `M${x} ${a.y} Q${rail} ${a.y} ${rail} ${a.y + 12} V${b.y - 12} Q${rail} ${b.y} ${x} ${b.y} m${side * 4} -3 l${-side * 4} 3 l${side * 4} 3`;
  }
  const mid = (a.right + b.left) / 2;
  const dy = b.y - a.y;
  if (!skip && a.current) {
    // All branches share the same trunk, including those nearest the current metric.
    const radius = Math.min(10, Math.abs(dy) / 2, (b.left - a.right) / 2);
    const bend = Math.sign(dy) * radius;
    return `M${a.right} ${a.y} H${mid - radius} q${radius} 0 ${radius} ${bend} V${b.y - bend} q0 ${bend} ${radius} ${bend} H${b.left} m-4 -3 l4 3 l-4 3`;
  }
  // An additional direct read or board reference can bypass an entire column.
  const curve = skip
    ? `C${a.right + 20} ${a.y} ${a.right + 4} 12 ${a.right + 24} 12 H${b.left - 24} C${b.left - 4} 12 ${b.left - 20} ${b.y} ${b.left} ${b.y}`
    : `C${mid} ${a.y} ${mid} ${b.y} ${b.left} ${b.y}`;
  return `M${a.right} ${a.y} ${curve} m-4 -3 l4 3 l-4 3`;
}

function Canvas({
  graph,
  versions,
  onOpen,
}: {
  graph: Lineage;
  versions: ReadonlyMap<string, string> | undefined;
  onOpen: (target: Target) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const [hover, setHover] = useState<string>();
  const [focus, setFocus] = useState<string>();
  const active = hover ?? focus;
  const { columns, edges } = graph;
  const inputs = useMemo(() => {
    const titles = new Map(columns.flat().map((node) => [node.key, node.target.title]));
    const names = new Map<string, string[]>();
    for (const { from, to } of edges) {
      const values = names.get(to) ?? [];
      values.push(titles.get(from)!);
      names.set(to, values);
    }
    return names;
  }, [columns, edges]);
  const lit = useMemo(() => (active ? traceLineage(active, edges) : null), [active, edges]);

  useLayoutEffect(() => {
    const box = frame.current;
    if (!box) return;
    const nodes = box.querySelectorAll<HTMLElement>("[data-node]");
    const draw = () => {
      const points = new Map<string, Point>();
      for (const n of nodes) {
        const column = Number(n.dataset.column);
        const siblings = columns[column]!;
        const order = Number(n.dataset.index);
        points.set(n.dataset.node!, {
          current: n.hasAttribute("aria-current"),
          left: n.offsetLeft,
          right: n.offsetLeft + n.offsetWidth,
          y: n.offsetTop + n.offsetHeight / 2,
          column,
          rail:
            siblings.length === 1
              ? 14
              : 10 + ((siblings.length - 1 - order) * 12) / (siblings.length - 1),
        });
      }
      const stacked = getComputedStyle(box).flexDirection === "column";
      setPaths(edges.map(({ from, to }) => connector(points.get(from)!, points.get(to)!, stacked)));
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(box);
    for (const n of nodes) observer.observe(n);
    return () => observer.disconnect();
  }, [edges, columns]);

  function node(n: LineageNode, index: number, column: number) {
    const [label, Icon] = roles[n.role];
    const { target, key } = n;
    const version =
      target.kind === "metric" && versions
        ? referenceVersion(target.version, versions.get(target.id))
        : "";
    const current = n.role === "current";
    const content = (
      <span className="min-w-0 flex-1 wrap-anywhere text-balance">
        {target.title}
        {version && (
          <span className="text-micro font-normal opacity-65 tabular-nums">&nbsp;{version}</span>
        )}
      </span>
    );
    const props = {
      "aria-description": [label, version, inputs.has(key) && `来自${inputs.get(key)!.join("、")}`]
        .filter(Boolean)
        .join("，"),
      "data-node": key,
      "data-column": column,
      "data-index": index,
      className: `flex w-full min-h-10 pointer-coarse:min-h-11 items-center gap-1 rounded-xl px-2.5 py-2 @min-[700px]:px-3 text-left text-caption leading-5 shadow-control transition-[opacity,background-color,box-shadow] motion-reduce:transition-none ${current ? "bg-brand text-brand-ink font-medium" : "cursor-pointer bg-raised hover:ring-1 hover:ring-ink/30 text-ink"} ${lit && !lit.has(key) ? "opacity-45" : ""}`,
    };
    const first = columns[column]![index - 1]?.role !== n.role;
    return (
      <div key={key} className="flex flex-col gap-2">
        {first && (
          <div
            className={`flex items-center gap-1.5 px-1 text-micro text-ink-2 ${index ? "mt-3" : ""}`}
          >
            <Icon aria-hidden className="size-3.5" />
            {label}
          </div>
        )}
        {current ? (
          <div {...props} aria-current="true">
            {content}
          </div>
        ) : (
          <button
            {...props}
            type="button"
            aria-label={target.title}
            onClick={() => onOpen(target)}
            onFocus={() => {
              setHover(undefined);
              setFocus(key);
            }}
            onBlur={() => setFocus(undefined)}
            onPointerEnter={(event) => {
              if (event.pointerType !== "touch") setHover(key);
            }}
            onPointerLeave={() => setHover(undefined)}
          >
            {content}
          </button>
        )}
      </div>
    );
  }

  return (
    <figure
      aria-label="上下游关系图"
      className="@container flex min-w-0 flex-col justify-center rounded-2xl bg-trough [background-image:radial-gradient(var(--color-hairline)_0.75px,transparent_0.8px)] [background-size:16px_16px]"
    >
      <div
        ref={frame}
        className={`relative mx-auto flex w-full flex-col items-center justify-center gap-6 px-8 @min-[398px]:px-4 @min-[700px]:px-5 py-6 @min-[980px]:gap-16 @min-[980px]:py-10 ${direction[columns.length]}`}
      >
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full overflow-visible text-ink"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        >
          <g stroke="currentColor" strokeWidth={1.25} opacity={lit ? 0.12 : 0.34}>
            {edges.map(({ from, to }, i) => (
              <path key={`${from}>${to}`} d={paths[i]} />
            ))}
          </g>
          {lit && (
            <g stroke="currentColor" strokeWidth={1.75} opacity={0.8}>
              {edges.map(
                ({ from, to }, i) =>
                  lit.has(from) && lit.has(to) && <path key={`${from}>${to}`} d={paths[i]} />,
              )}
            </g>
          )}
        </svg>
        {columns.map((col, i) => (
          <div key={col[0]!.role} className="flex w-full min-w-0 max-w-56 flex-col gap-2">
            {col.map((n, index) => node(n, index, i))}
          </div>
        ))}
      </div>
    </figure>
  );
}

export function MetricLineage({
  inspection,
  versions,
  sources,
  open,
  openBoard,
}: {
  inspection: MetricInspection;
  versions: ReadonlyMap<string, string> | undefined;
  sources: readonly WorkspaceSource[];
  open: PageProps["open"];
  openBoard: PageProps["navigation"]["openBoard"];
}) {
  const graph = useMemo(() => metricLineage(inspection, sources), [inspection, sources]);
  const [expanded, setExpanded] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  if (!graph.edges.length) return null;
  function visit(target: Target) {
    setExpanded(false);
    if (target.kind === "board") openBoard(target.id);
    else open(target);
  }
  return (
    <SheetSection
      title="上下游"
      action={
        <Button
          size="xs"
          variant="tertiary-subtle"
          onClick={() => setExpanded(true)}
          aria-haspopup="dialog"
        >
          <Maximize2 aria-hidden className="size-3.5" />
          放大关系图
        </Button>
      }
    >
      <Canvas graph={graph} versions={versions} onOpen={visit} />
      <DialogRoot open={expanded} onOpenChange={setExpanded}>
        <DialogPopup
          variant="stage"
          initialFocus={heading}
          className="w-full max-w-[1280px] min-h-0 max-h-[calc(100dvh-2rem)] h-[min(800px,calc(100dvh-2rem))] md:h-[min(800px,calc(100dvh-2rem))]"
        >
          <DialogHeader>
            <DialogTitle tabIndex={-1} ref={heading} className="outline-none">
              {inspection.metric.title} · 上下游
            </DialogTitle>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2 sm:px-4 sm:pb-4 [&>figure]:flex-auto">
            <Canvas graph={graph} versions={versions} onOpen={visit} />
          </div>
        </DialogPopup>
      </DialogRoot>
    </SheetSection>
  );
}
