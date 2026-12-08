import { LoadingMark, PLOT_RADIUS } from "@pa/result-view";
import type { CapabilityMapDto, CatalogDto } from "@pa/semantic";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { DatabaseIcon, FolderIcon, MinusIcon, PlusIcon, ScanIcon, TagIcon } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import {
  Button,
  DimensionIcon,
  EmptyPanel,
  InspectorProfileCard,
  InspectorRow,
  InspectorSection,
  ListCategoryPill,
  MetricIcon,
  ProfileAside,
  useSetStageAside,
} from "#/ui/index";
import {
  buildCapabilityGraph,
  type CapabilityGraph,
  type CapabilityNodeRef,
  capabilityNodeId,
  highlightFor,
  NODE_HEIGHT,
  NODE_WIDTH,
  visibleCapabilityEdges,
} from "./capability_layout";

const HANDLE_STYLE = {
  opacity: 0,
  pointerEvents: "none",
  width: 1,
  height: 1,
  minWidth: 1,
  minHeight: 1,
} as const;

type CapabilityNodeData = {
  ref: CapabilityNodeRef;
  summary: string;
  dimmed: boolean;
  active: boolean;
};

type CapabilityFlowNode = Node<CapabilityNodeData, "capability">;
type LaneLabelFlowNode = Node<{ title: string; hub: boolean }, "lane_label">;
type CapabilityEdgeData = { chip?: string };
type CapabilityFlowEdge = Edge<CapabilityEdgeData, "capability">;

const PRO_OPTIONS = { hideAttribution: true };
const MAP_FIT_VIEW = { padding: 0.12 };

function nodeIcon(ref: CapabilityNodeRef): ReactElement {
  if (ref.kind === "metric_domain") return <FolderIcon />;
  if (ref.kind === "dimension_group") return <TagIcon />;
  return <DatabaseIcon />;
}

function nodeTitle(ref: CapabilityNodeRef): string {
  if (ref.kind === "dimension_group") return ref.group.title;
  if (ref.kind === "metric_domain") return ref.domain.title;
  return ref.dataset.title;
}

function nodeSummary(ref: CapabilityNodeRef, graph: CapabilityGraph): string {
  if (ref.kind === "dimension_group") {
    return `${ref.group.members.length} 个分析维度`;
  }
  if (ref.kind === "metric_domain") {
    const domainMeasureSet = new Set(ref.domain.members);
    const datasetCount = graph.datasets.filter((dataset) =>
      dataset.measures.some((id) => domainMeasureSet.has(id)),
    ).length;
    return `${ref.domain.members.length} 个指标 · ${datasetCount} 个数据来源`;
  }
  const parts: string[] = [];
  if (ref.dataset.dimensions.length > 0) parts.push(`${ref.dataset.dimensions.length} 个分析维度`);
  if (ref.dataset.measures.length > 0) parts.push(`${ref.dataset.measures.length} 个指标`);
  return parts.join(" · ");
}

function CapabilityNode({ data }: NodeProps<CapabilityFlowNode>): ReactElement {
  const { ref } = data;
  return (
    <div
      className={cn(
        "flex cursor-pointer flex-col justify-center rounded-md border bg-surface-primary transition duration-150 hover:border-primary",
        data.active && "border-primary ring-1 ring-primary",
        data.dimmed && "opacity-30",
      )}
      style={{ width: NODE_WIDTH, minHeight: NODE_HEIGHT }}
    >
      <Handle
        id="source-left"
        isConnectable={false}
        position={Position.Left}
        style={HANDLE_STYLE}
        type="source"
      />
      <Handle
        id="source-right"
        isConnectable={false}
        position={Position.Right}
        style={HANDLE_STYLE}
        type="source"
      />
      <Handle
        id="target-left"
        isConnectable={false}
        position={Position.Left}
        style={HANDLE_STYLE}
        type="target"
      />
      <Handle
        id="target-right"
        isConnectable={false}
        position={Position.Right}
        style={HANDLE_STYLE}
        type="target"
      />
      <header className="flex items-center gap-2 px-3 pt-2.5">
        <span aria-hidden="true" className="shrink-0 text-primary [&_svg]:size-4">
          {nodeIcon(ref)}
        </span>
        <div className="min-w-0 flex-1 truncate font-book text-primary text-xs">
          {nodeTitle(ref)}
        </div>
      </header>
      <div className="px-3 pt-1 pb-2.5 text-secondary text-2xs">{data.summary}</div>
    </div>
  );
}

function LaneLabelNode({ data }: NodeProps<LaneLabelFlowNode>): ReactElement {
  return (
    <div
      className={cn("font-book text-xs", data.hub ? "text-primary" : "text-secondary")}
      style={{ width: NODE_WIDTH }}
    >
      {data.title}
    </div>
  );
}

function CapabilityEdge({
  id,
  data,
  markerEnd,
  sourcePosition,
  sourceX,
  sourceY,
  style,
  targetPosition,
  targetX,
  targetY,
}: EdgeProps<CapabilityFlowEdge>): ReactElement {
  const [path, labelX, labelY] = getBezierPath({
    sourcePosition,
    sourceX,
    sourceY,
    targetPosition,
    targetX,
    targetY,
  });
  return (
    <>
      <BaseEdge id={id} markerEnd={markerEnd} path={path} style={style} />
      {data?.chip ? (
        <EdgeLabelRenderer>
          <div
            className="pointer-events-none absolute rounded-sm border border-trans-10 bg-surface-primary px-1.5 py-0.5 text-[11px] text-secondary leading-none"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {data.chip}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const NODE_TYPES = { capability: CapabilityNode, lane_label: LaneLabelNode };
const EDGE_TYPES = { capability: CapabilityEdge };

function MapCameraControls(): ReactElement {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  return (
    <Panel className="flex flex-col gap-1" position="bottom-left">
      <Button aria-label="放大" onClick={() => void zoomIn()} size="icon-sm">
        <PlusIcon aria-hidden="true" />
      </Button>
      <Button aria-label="缩小" onClick={() => void zoomOut()} size="icon-sm">
        <MinusIcon aria-hidden="true" />
      </Button>
      <Button aria-label="回到全景" onClick={() => void fitView(MAP_FIT_VIEW)} size="icon-sm">
        <ScanIcon aria-hidden="true" />
      </Button>
    </Panel>
  );
}

type ListedItem = {
  id: string;
  title: string;
  kind: "dimension" | "measure";
};

function MemberSection({
  title,
  items,
  onNavigateCatalog,
}: {
  title: string;
  items: readonly ListedItem[];
  onNavigateCatalog?: (tab: "metrics" | "dimensions", itemId: string) => void;
}): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <InspectorSection collapsible title={`${title}（${items.length}）`}>
      {items.map((item) => (
        <InspectorRow
          icon={item.kind === "dimension" ? <DimensionIcon /> : <MetricIcon />}
          key={item.id}
          label={item.title}
          onClick={
            onNavigateCatalog
              ? () =>
                  onNavigateCatalog(item.kind === "dimension" ? "dimensions" : "metrics", item.id)
              : undefined
          }
        />
      ))}
    </InspectorSection>
  );
}

function RelationRow({
  label,
  names,
}: {
  label: string;
  names: readonly string[];
}): ReactElement | null {
  if (names.length === 0) return null;
  return (
    <InspectorRow label={label}>
      <div className="flex flex-wrap justify-end gap-1">
        {names.map((name) => (
          <ListCategoryPill key={name}>{name}</ListCategoryPill>
        ))}
      </div>
    </InspectorRow>
  );
}

function CapabilityInspector({
  nodeRef,
  graph,
  catalog,
  onClose,
  onNavigateCatalog,
}: {
  nodeRef: CapabilityNodeRef;
  graph: CapabilityGraph;
  catalog: CatalogDto;
  onClose: () => void;
  onNavigateCatalog?: (tab: "metrics" | "dimensions", itemId: string) => void;
}): ReactElement {
  const measureById = useMemo(
    () => new Map(catalog.measures.map((measure) => [measure.id, measure])),
    [catalog],
  );
  const dimensionById = useMemo(
    () => new Map(catalog.dimensions.map((dimension) => [dimension.id, dimension])),
    [catalog],
  );

  const relations: Array<{ label: string; names: string[] }> = [];
  let description = "";

  if (nodeRef.kind === "dimension_group") {
    description = nodeRef.group.description;
    const memberSet = new Set(nodeRef.group.members);
    relations.push({
      label: "可用于",
      names: graph.domains
        .filter((domain) => domain.compatibleDimensions.some((id) => memberSet.has(id)))
        .map((domain) => domain.title),
    });
  } else if (nodeRef.kind === "metric_domain") {
    description = nodeRef.domain.description;
    const memberSet = new Set(nodeRef.domain.members);
    relations.push({
      label: "数据来源",
      names: graph.datasets
        .filter((dataset) => dataset.measures.some((id) => memberSet.has(id)))
        .map((dataset) => dataset.title),
    });
  } else {
    const datasetMeasureSet = new Set(nodeRef.dataset.measures);
    relations.push({
      label: "所属指标域",
      names: graph.domains
        .filter((domain) => domain.members.some((id) => datasetMeasureSet.has(id)))
        .map((domain) => domain.title),
    });
  }

  const renderBody = () => {
    if (nodeRef.kind === "dimension_group") {
      const members: ListedItem[] = nodeRef.group.members.flatMap((id) => {
        const dimension = dimensionById.get(id);
        return dimension ? [{ id, title: dimension.title, kind: "dimension" as const }] : [];
      });
      const memberSet = new Set(nodeRef.group.members);
      const sourceDatasets = graph.datasets
        .map((dataset) => ({
          dataset,
          sharedCount: dataset.dimensions.filter((id) => memberSet.has(id)).length,
        }))
        .filter((entry) => entry.sharedCount > 0);

      return (
        <>
          <MemberSection items={members} onNavigateCatalog={onNavigateCatalog} title="分析维度" />
          {sourceDatasets.length > 0 ? (
            <InspectorSection collapsible title="数据来源">
              {sourceDatasets.map(({ dataset, sharedCount }) => (
                <InspectorRow key={dataset.id} label={dataset.title}>
                  {`${sharedCount} 个维度`}
                </InspectorRow>
              ))}
            </InspectorSection>
          ) : null}
        </>
      );
    }

    if (nodeRef.kind === "metric_domain") {
      const metrics: ListedItem[] = nodeRef.domain.members.flatMap((id) => {
        const measure = measureById.get(id);
        return measure ? [{ id, title: measure.title, kind: "measure" as const }] : [];
      });
      const domainDimSet = new Set(nodeRef.domain.compatibleDimensions);

      return (
        <>
          <MemberSection items={metrics} onNavigateCatalog={onNavigateCatalog} title="指标" />
          {graph.dimensionGroups.map((group) => {
            const groupItems: ListedItem[] = group.members.flatMap((id) => {
              if (!domainDimSet.has(id)) return [];
              const dimension = dimensionById.get(id);
              return dimension ? [{ id, title: dimension.title, kind: "dimension" as const }] : [];
            });
            return (
              <MemberSection
                items={groupItems}
                key={group.id}
                onNavigateCatalog={onNavigateCatalog}
                title={group.title}
              />
            );
          })}
        </>
      );
    }

    const datasetDims: ListedItem[] = nodeRef.dataset.dimensions.flatMap((id) => {
      const dimension = dimensionById.get(id);
      return dimension ? [{ id, title: dimension.title, kind: "dimension" as const }] : [];
    });
    const datasetMeasures: ListedItem[] = nodeRef.dataset.measures.flatMap((id) => {
      const measure = measureById.get(id);
      return measure ? [{ id, title: measure.title, kind: "measure" as const }] : [];
    });
    const datasetDimSet = new Set(nodeRef.dataset.dimensions);
    const relatedHierarchies = catalog.hierarchies
      .filter((hierarchy) => hierarchy.levels.every((levelId) => datasetDimSet.has(levelId)))
      .map((hierarchy) => {
        const levelTitles = hierarchy.levels
          .map((levelId) => dimensionById.get(levelId)?.title)
          .filter((title): title is string => Boolean(title));
        return {
          id: hierarchy.id,
          title: hierarchy.title || "层级结构",
          chain: levelTitles.join(" → "),
        };
      })
      .filter((entry) => entry.chain.length > 0);

    return (
      <>
        <MemberSection items={datasetDims} onNavigateCatalog={onNavigateCatalog} title="分析维度" />
        <MemberSection items={datasetMeasures} onNavigateCatalog={onNavigateCatalog} title="指标" />
        {relatedHierarchies.length > 0 ? (
          <InspectorSection collapsible title="层级结构">
            {relatedHierarchies.map((hierarchy) => (
              <InspectorRow key={hierarchy.id} label={hierarchy.title}>
                {hierarchy.chain}
              </InspectorRow>
            ))}
          </InspectorSection>
        ) : null}
      </>
    );
  };

  return (
    <ProfileAside closeLabel="关闭详情" label="能力地图详情" onClose={onClose}>
      <InspectorProfileCard
        description={description || undefined}
        icon={nodeIcon(nodeRef)}
        title={nodeTitle(nodeRef)}
      >
        {relations.map((relation) => (
          <RelationRow key={relation.label} label={relation.label} names={relation.names} />
        ))}
      </InspectorProfileCard>
      {renderBody()}
    </ProfileAside>
  );
}

function CapabilityMapCanvas({
  catalog,
  capabilityMap,
  onNavigateCatalog,
}: {
  catalog: CatalogDto;
  capabilityMap: CapabilityMapDto;
  onNavigateCatalog?: (tab: "metrics" | "dimensions", itemId: string) => void;
}): ReactElement {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { fitView } = useReactFlow();

  const graph = useMemo(
    () => buildCapabilityGraph(catalog, capabilityMap),
    [catalog, capabilityMap],
  );
  const highlight = useMemo(() => highlightFor(graph.edges, selectedId), [graph.edges, selectedId]);

  const cameraReady = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!cameraReady.current) {
      cameraReady.current = true;
      return;
    }
    const targets = highlight ? [...highlight.nodes].map((id) => ({ id })) : undefined;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        void fitView({ duration: 300, maxZoom: 1, nodes: targets, padding: 0.15 });
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
    };
  }, [fitView, highlight]);

  const nodes = useMemo<Array<CapabilityFlowNode | LaneLabelFlowNode>>(() => {
    const laneNodes: LaneLabelFlowNode[] = graph.laneLabels.map((lane) => ({
      id: `lane:${lane.key}`,
      type: "lane_label" as const,
      position: lane.position,
      draggable: false,
      focusable: false,
      selectable: false,
      style: { pointerEvents: "none" as const },
      data: { title: lane.title, hub: lane.hub },
    }));

    const capabilityNodes: CapabilityFlowNode[] = graph.refs.map((ref) => {
      const id = capabilityNodeId(ref);
      return {
        id,
        type: "capability" as const,
        position: graph.positions.get(id) ?? { x: 0, y: 0 },
        height: NODE_HEIGHT,
        data: {
          ref,
          summary: nodeSummary(ref, graph),
          dimmed: highlight ? !highlight.nodes.has(id) : false,
          active: selectedId === id,
        },
      };
    });

    return [...laneNodes, ...capabilityNodes];
  }, [graph, highlight, selectedId]);

  const edges = useMemo<CapabilityFlowEdge[]>(
    () =>
      visibleCapabilityEdges(graph.edges, highlight).map((edge) => {
        const lit = highlight?.edges.has(edge.id) ?? false;
        const stroke = lit ? "var(--primary)" : "var(--trans-15)";
        return {
          id: edge.id,
          type: "capability" as const,
          source: edge.source,
          target: edge.target,
          sourceHandle: edge.sourceHandle,
          targetHandle: edge.targetHandle,
          style: {
            stroke,
            strokeWidth: lit ? 2 : 1.25,
            opacity: highlight && !lit ? 0.15 : 1,
          },
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: stroke },
          data:
            lit && edge.kind === "binding" ? { chip: `${edge.includes} 项内容` } : ({} as const),
        };
      }),
    [graph.edges, highlight],
  );

  const selectedRef = useMemo(
    () => graph.refs.find((ref) => capabilityNodeId(ref) === selectedId) ?? null,
    [graph.refs, selectedId],
  );

  const clearSelection = useCallback(() => setSelectedId(null), []);

  useSetStageAside(
    useMemo(
      () =>
        selectedRef ? (
          <CapabilityInspector
            catalog={catalog}
            graph={graph}
            nodeRef={selectedRef}
            onClose={clearSelection}
            onNavigateCatalog={onNavigateCatalog}
          />
        ) : null,
      [catalog, graph, selectedRef, clearSelection, onNavigateCatalog],
    ),
    clearSelection,
    "profile",
    "能力地图详情",
  );

  if (graph.refs.length === 0) {
    return (
      <EmptyPanel description="当前语义包暂无可展示的公开能力组件。" text="暂无数据能力地图" />
    );
  }

  return (
    <div
      className="h-[calc(100svh-11rem)] min-h-[520px] w-full overflow-hidden border border-trans-10 bg-surface-primary"
      style={{ borderRadius: PLOT_RADIUS }}
    >
      <ReactFlow
        edges={edges}
        edgeTypes={EDGE_TYPES}
        fitView
        fitViewOptions={MAP_FIT_VIEW}
        maxZoom={1.5}
        minZoom={0.2}
        nodes={nodes}
        nodesConnectable={false}
        nodesDraggable={false}
        nodeTypes={NODE_TYPES}
        onNodeClick={(_, node) => {
          if (node.type === "capability") setSelectedId(node.id);
        }}
        onPaneClick={clearSelection}
        panOnScroll
        proOptions={PRO_OPTIONS}
        zoomOnScroll={false}
      >
        <Background color="var(--trans-10)" gap={24} variant={BackgroundVariant.Dots} />
        <MapCameraControls />
      </ReactFlow>
    </div>
  );
}

export function CapabilityMapPanel({
  catalog,
  onNavigateCatalog,
}: {
  catalog: CatalogDto | null;
  onNavigateCatalog?: (tab: "metrics" | "dimensions", itemId: string) => void;
}): ReactElement {
  // @xyflow/react relies on browser DOM layout measurements; defer canvas mount until hydrated.
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!catalog) {
    return <LoadingMark className="py-16" />;
  }

  if (!catalog.capability_map) {
    return <EmptyPanel text="数据能力地图暂不可用" />;
  }

  if (!mounted) {
    return (
      <div
        className="flex h-[calc(100svh-11rem)] min-h-[520px] w-full items-center justify-center border border-trans-10 bg-surface-primary"
        style={{ borderRadius: PLOT_RADIUS }}
      >
        <LoadingMark />
      </div>
    );
  }

  return (
    <ReactFlowProvider>
      <CapabilityMapCanvas
        capabilityMap={catalog.capability_map}
        catalog={catalog}
        onNavigateCatalog={onNavigateCatalog}
      />
    </ReactFlowProvider>
  );
}
