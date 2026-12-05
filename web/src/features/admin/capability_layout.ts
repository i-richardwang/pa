import type { CapabilityMapDto, CatalogDto } from "@pa/semantic";

export const NODE_WIDTH = 272;
export const NODE_HEIGHT = 88;
export const COLUMN_GAP = 176;
export const NODE_GAP = 32;
export const LANE_LABEL_OFFSET = 48;

export type LaneKey = "dimensions" | "metric_domains" | "facts";

const LANE_TITLES: Record<LaneKey, string> = {
  dimensions: "维度组",
  metric_domains: "指标域",
  facts: "数据来源",
};

export type PublicDimensionGroupNode = {
  id: string;
  title: string;
  description: string;
  members: string[];
};

export type PublicDomainNode = {
  id: string;
  title: string;
  description: string;
  members: string[];
  compatibleDimensions: string[];
};

export type PublicDatasetNode = {
  id: string;
  title: string;
  time_source: string;
  dimensions: string[];
  measures: string[];
};

export type CapabilityNodeRef =
  | { kind: "dimension_group"; group: PublicDimensionGroupNode }
  | { kind: "metric_domain"; domain: PublicDomainNode }
  | { kind: "dataset"; dataset: PublicDatasetNode };

export function capabilityNodeId(ref: CapabilityNodeRef): string {
  if (ref.kind === "dimension_group") return `dimension_group:${ref.group.id}`;
  if (ref.kind === "metric_domain") return `domain:${ref.domain.id}`;
  return `dataset:${ref.dataset.id}`;
}

export type CapabilityEdgeRef = {
  id: string;
  source: string;
  target: string;
  sourceHandle: "source-left" | "source-right";
  targetHandle: "target-left" | "target-right";
  includes: number;
  kind: "binding" | "attribute";
};

export type NodePosition = { x: number; y: number };

export type CapabilityLaneLabel = {
  key: LaneKey;
  title: string;
  hub: boolean;
  position: NodePosition;
};

export type CapabilityGraph = {
  dimensionGroups: PublicDimensionGroupNode[];
  domains: PublicDomainNode[];
  datasets: PublicDatasetNode[];
  refs: CapabilityNodeRef[];
  edges: CapabilityEdgeRef[];
  positions: Map<string, NodePosition>;
  laneLabels: CapabilityLaneLabel[];
};

export type CapabilityHighlight = {
  nodes: ReadonlySet<string>;
  edges: ReadonlySet<string>;
};

function hasTitle(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function filterPublicCapabilityComponents(
  catalog: Pick<CatalogDto, "measures" | "dimensions">,
  map: CapabilityMapDto,
): {
  dimensionGroups: PublicDimensionGroupNode[];
  domains: PublicDomainNode[];
  datasets: PublicDatasetNode[];
} {
  const publicMeasureById = new Map(
    catalog.measures
      .filter((measure) => hasTitle(measure.title))
      .map((measure) => [measure.id, measure]),
  );
  const publicDimensionIds = new Set(
    catalog.dimensions
      .filter((dimension) => hasTitle(dimension.title))
      .map((dimension) => dimension.id),
  );

  const dimensionGroups: PublicDimensionGroupNode[] = [];
  for (const group of map.dimension_groups) {
    if (!hasTitle(group.title)) continue;
    const members = group.members.filter((id) => publicDimensionIds.has(id));
    if (members.length === 0) continue;
    dimensionGroups.push({
      id: group.id,
      title: group.title.trim(),
      description: group.description,
      members,
    });
  }

  const datasets: PublicDatasetNode[] = [];
  for (const dataset of map.datasets) {
    if (!hasTitle(dataset.title)) continue;
    const dimensions = dataset.dimensions.filter((id) => publicDimensionIds.has(id));
    const measures = dataset.measures.filter((id) => publicMeasureById.has(id));
    if (dimensions.length === 0 && measures.length === 0) continue;
    datasets.push({
      id: dataset.id,
      title: dataset.title.trim(),
      time_source: dataset.time_source,
      dimensions,
      measures,
    });
  }

  const domains: PublicDomainNode[] = [];
  for (const domain of map.domains) {
    if (!hasTitle(domain.title)) continue;
    const members = domain.members.filter((id) => publicMeasureById.has(id));
    if (members.length === 0) continue;

    const compatibleSet = new Set<string>();
    for (const measureId of members) {
      const measure = publicMeasureById.get(measureId);
      for (const dimId of measure?.feasibility.dimensions ?? []) {
        if (publicDimensionIds.has(dimId)) compatibleSet.add(dimId);
      }
    }
    if (compatibleSet.size === 0) {
      const memberSet = new Set(members);
      for (const dataset of datasets) {
        if (dataset.measures.some((measureId) => memberSet.has(measureId))) {
          for (const dimId of dataset.dimensions) compatibleSet.add(dimId);
        }
      }
    }

    domains.push({
      id: domain.id,
      title: domain.title.trim(),
      description: domain.description,
      members,
      compatibleDimensions: [...compatibleSet],
    });
  }

  return { dimensionGroups, domains, datasets };
}

export function buildCapabilityGraph(
  catalog: Pick<CatalogDto, "measures" | "dimensions">,
  map: CapabilityMapDto,
): CapabilityGraph {
  const { dimensionGroups, domains, datasets } = filterPublicCapabilityComponents(catalog, map);

  const edges: CapabilityEdgeRef[] = [];
  const datasetDegree = new Map<string, number>();
  const groupDegree = new Map<string, number>();
  const domainDegree = new Map<string, number>();

  for (const domain of domains) {
    const domainNodeId = `domain:${domain.id}`;
    const domainMeasureSet = new Set(domain.members);
    const domainDimSet = new Set(domain.compatibleDimensions);

    for (const group of dimensionGroups) {
      const sharedDimensions = group.members.filter((id) => domainDimSet.has(id)).length;
      if (sharedDimensions === 0) continue;
      edges.push({
        id: `binding:${domain.id}->dimension_group:${group.id}`,
        source: domainNodeId,
        target: `dimension_group:${group.id}`,
        sourceHandle: "source-left",
        targetHandle: "target-right",
        includes: sharedDimensions,
        kind: "binding",
      });
      groupDegree.set(group.id, (groupDegree.get(group.id) ?? 0) + 1);
      domainDegree.set(domain.id, (domainDegree.get(domain.id) ?? 0) + 1);
    }

    for (const dataset of datasets) {
      const sharedMeasures = dataset.measures.filter((id) => domainMeasureSet.has(id)).length;
      if (sharedMeasures === 0) continue;
      edges.push({
        id: `binding:${domain.id}->dataset:${dataset.id}`,
        source: domainNodeId,
        target: `dataset:${dataset.id}`,
        sourceHandle: "source-right",
        targetHandle: "target-left",
        includes: sharedMeasures,
        kind: "binding",
      });
      datasetDegree.set(dataset.id, (datasetDegree.get(dataset.id) ?? 0) + 1);
      domainDegree.set(domain.id, (domainDegree.get(domain.id) ?? 0) + 1);
    }
  }

  for (const dataset of datasets) {
    const datasetDimSet = new Set(dataset.dimensions);
    for (const group of dimensionGroups) {
      const sharedDimensions = group.members.filter((id) => datasetDimSet.has(id)).length;
      if (sharedDimensions === 0) continue;
      edges.push({
        id: `attribute:${dataset.id}->dimension_group:${group.id}`,
        source: `dataset:${dataset.id}`,
        target: `dimension_group:${group.id}`,
        sourceHandle: "source-left",
        targetHandle: "target-right",
        includes: sharedDimensions,
        kind: "attribute",
      });
    }
  }

  const sortedGroups = [...dimensionGroups].sort(
    (a, b) =>
      (groupDegree.get(b.id) ?? 0) - (groupDegree.get(a.id) ?? 0) ||
      b.members.length - a.members.length ||
      a.id.localeCompare(b.id),
  );
  const sortedDomains = [...domains].sort(
    (a, b) =>
      (domainDegree.get(b.id) ?? 0) - (domainDegree.get(a.id) ?? 0) ||
      b.members.length - a.members.length ||
      a.id.localeCompare(b.id),
  );
  const sortedDatasets = [...datasets].sort(
    (a, b) =>
      (datasetDegree.get(b.id) ?? 0) - (datasetDegree.get(a.id) ?? 0) ||
      b.dimensions.length + b.measures.length - (a.dimensions.length + a.measures.length) ||
      a.id.localeCompare(b.id),
  );

  const lanes: Array<{ key: LaneKey; refs: CapabilityNodeRef[] }> = [
    {
      key: "dimensions",
      refs: sortedGroups.map((group) => ({ kind: "dimension_group", group }) as const),
    },
    {
      key: "metric_domains",
      refs: sortedDomains.map((domain) => ({ kind: "metric_domain", domain }) as const),
    },
    {
      key: "facts",
      refs: sortedDatasets.map((dataset) => ({ kind: "dataset", dataset }) as const),
    },
  ];

  const lanesWithHeight = lanes.map((lane) => ({
    ...lane,
    height:
      lane.refs.length === 0
        ? 0
        : lane.refs.length * NODE_HEIGHT + (lane.refs.length - 1) * NODE_GAP,
  }));
  const maxHeight = Math.max(...lanesWithHeight.map((lane) => lane.height), NODE_HEIGHT);

  const positions = new Map<string, NodePosition>();
  const laneLabels: CapabilityLaneLabel[] = [];

  lanesWithHeight.forEach(({ key, refs, height }, laneIndex) => {
    const x = laneIndex * (NODE_WIDTH + COLUMN_GAP);
    const top = (maxHeight - height) / 2;
    laneLabels.push({
      key,
      title: LANE_TITLES[key],
      hub: key === "metric_domains",
      position: { x, y: top - LANE_LABEL_OFFSET },
    });
    refs.forEach((ref, index) => {
      positions.set(capabilityNodeId(ref), {
        x,
        y: top + index * (NODE_HEIGHT + NODE_GAP),
      });
    });
  });

  const refs: CapabilityNodeRef[] = lanes.flatMap((lane) => lane.refs);

  return {
    dimensionGroups: sortedGroups,
    domains: sortedDomains,
    datasets: sortedDatasets,
    refs,
    edges,
    positions,
    laneLabels,
  };
}

export function highlightFor(
  edges: readonly CapabilityEdgeRef[],
  selectedNodeId: string | null,
): CapabilityHighlight | null {
  if (!selectedNodeId) return null;
  const nodes = new Set<string>([selectedNodeId]);
  const litEdges = new Set<string>();
  for (const edge of edges) {
    if (edge.source !== selectedNodeId && edge.target !== selectedNodeId) continue;
    litEdges.add(edge.id);
    nodes.add(edge.source);
    nodes.add(edge.target);
  }
  return { nodes, edges: litEdges };
}

export function visibleCapabilityEdges(
  edges: readonly CapabilityEdgeRef[],
  highlight: CapabilityHighlight | null,
): CapabilityEdgeRef[] {
  return edges.filter(
    (edge) => edge.kind === "binding" || (highlight?.edges.has(edge.id) ?? false),
  );
}
