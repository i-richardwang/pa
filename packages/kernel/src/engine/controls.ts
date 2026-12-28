import type {
  CardContext,
  CardHierarchy,
  CardSourceMeta,
  CardSourceColumn,
  CrystalDimensionOption,
} from "../protocol/card.ts";
import { isCategorical, sameValueUnit } from "../protocol/schema_primitives.ts";
import { own, type OutputColumn } from "../protocol/types.ts";
import { orgScopeSources, type DimensionHierarchySpec } from "./catalog.ts";
import type { CheckedGraph, DefinedGraph } from "./check_context.ts";
import { sameOrder } from "./expr_check.ts";
import { filterPlacement } from "./population.ts";
import { nodeInputs } from "./ir.ts";

type Graph = CheckedGraph | DefinedGraph;

/**
 * A static projection or reduction stops carrying new grouping columns without affecting
 * predicates on the rows it consumed.
 */
function groupKeys(graph: Graph, keys: ReadonlySet<string>) {
  if (!graph.supports_group_by) return new Set<string>();
  const eligible = new Set(
    [...keys].filter((k) => !graph.fixed_dimensions.has(k) && !graph.required_dimensions.has(k)),
  );
  const outputs = new Map<string, Set<string>>();
  for (const { node, linked, type, input_types, origin, alias_of } of graph.nodes) {
    const id = node.id;
    if (alias_of) {
      outputs.set(id, outputs.get(alias_of)!);
      continue;
    }
    const [left, right] = nodeInputs(linked).map((input) => outputs.get(input)!);
    const carries = new Set<string>();
    outputs.set(id, carries);
    for (const key of eligible) {
      const takes = (open?: true) => !!open && !origin?.callee.fixed?.has(key);
      const column = own(type.columns, key);
      let added = false;
      switch (linked.op) {
        case "survey_summarize":
          added = takes(linked.with_group_by);
          break;
        case "aggregate":
          if (takes(linked.with_group_by)) {
            if (!left!.has(key)) eligible.delete(key);
            added = true;
          }
          break;
        case "select":
          if (takes(linked.pass_group_by)) {
            if (!left!.has(key) || linked.columns.some((c) => c.as === key && c.column !== key))
              eligible.delete(key);
            added = true;
          }
          break;
        case "join": {
          const aligned = takes(linked.on_group_by);
          const includeRight =
            !linked.right_prefix && linked.join_type !== "semi" && linked.join_type !== "anti";
          if (aligned && !(left!.has(key) && right!.has(key))) eligible.delete(key);
          if (
            !aligned &&
            includeRight &&
            left!.has(key) &&
            right!.has(key) &&
            !linked.on.some((p) => p.left === key && p.right === key)
          )
            eligible.delete(key);
          added = left!.has(key) || (includeRight && right!.has(key));
          break;
        }
        case "union": {
          const present = linked.inputs.map((input) => outputs.get(input)!.has(key));
          if (present.some(Boolean) && !present.every(Boolean)) eligible.delete(key);
          added = present.every(Boolean);
          break;
        }
        case "scan":
          break;
        default:
          added = !!left?.has(key);
          if (added && column && !own(input_types[0]!.columns, key)) eligible.delete(key);
      }
      if (
        column
          ? column.role === "dimension" &&
            column.scope_tag !== "unreadable" &&
            !column.identity &&
            !column.row_identifying &&
            !column.guard_taint?.cross_entity
          : added
      )
        carries.add(key);
      if (added && column?.role === "measure") eligible.delete(key);
    }
  }
  const output = outputs.get(graph.output.node.id)!;
  return new Set([...eligible].filter((key) => output.has(key)));
}

function population(graph: Graph) {
  const reads = new Set(graph.output.population.flatMap((p) => p.reads));
  return {
    graph,
    sources: new Map(
      graph.nodes.filter((n) => reads.has(n.node.id)).map((n) => [n.node.id, n.scan!.source]),
    ),
  };
}

/** Candidate values belong to the fields a condition actually reaches, including after deduplication. */
function fieldSources(counted: ReturnType<typeof population>[], key: string) {
  const ids = new Set<string>();
  for (const { graph, sources } of counted) {
    const { targets, unreached, slices } = filterPlacement(graph, key);
    if (unreached.length) {
      if (!slices) return [];
      for (const source of sources.values()) if (own(source.columns, key)) ids.add(source.id);
      continue;
    }
    for (const target of targets) {
      for (const origin of target!) {
        for (const field of origin.fields ?? [origin]) {
          const source = sources.get(field.node);
          if (!source || field.column !== key) return [];
          ids.add(source.id);
        }
      }
    }
  }
  return [...ids];
}

/**
 * Legal values shared by every participating closed domain (`ordered_values`).
 * Returns `undefined` when every participating column is open; an empty array means no value can
 * satisfy all closed domains. Preserves the order of the first closed domain.
 */
export function commonClosedDomain(
  domains: readonly (readonly string[] | undefined)[],
): string[] | undefined {
  const closed = domains.filter((d): d is readonly string[] => !!d?.length);
  if (!closed.length) return undefined;
  const [first, ...rest] = closed;
  const sets = rest.map((d) => new Set(d));
  return [...new Set(first!)].filter((value) => sets.every((set) => set.has(value)));
}

/** Menus and value lookup read the same authorized fields of the counted rows. */
function analysisFields(
  graphs: Graph[],
  sources: readonly CardSourceMeta[],
  columns: OutputColumn[],
) {
  const visible = new Map(sources.map((s) => [s.id, s]));
  for (const graph of graphs)
    for (const { scan } of graph.nodes)
      if (scan && scan.source.role !== "entity_survival" && !visible.has(scan.source.id)) return;
  const counted = graphs.map(population);
  const ids = new Set(counted.flatMap(({ sources }) => [...sources.values()].map((s) => s.id)));
  const active = [...ids].map((id) => visible.get(id)!);
  function field(key: string) {
    const sourceIds = fieldSources(counted, key);
    const input: CardSourceColumn[] = [];
    for (const id of sourceIds) {
      const source = visible.get(id)!;
      const col = source.columns.find((c) => c.name === key);
      if (!col || col.hidden || col.identity || key === source.time_column) return;
      if (
        source.privacy_tier === "strict_anonymous" &&
        !source.safe_slice_dimensions?.includes(key)
      )
        return;
      input.push(col);
    }
    const [col] = input;
    if (!col) return;
    const categorical = isCategorical(col.scalar);
    const output = columns.find((c) => c.key === key);
    if (output && output.role !== "dimension") return;
    const compatible = (c: CardSourceColumn | OutputColumn) =>
      c.scalar === col.scalar && sameValueUnit(c.value_unit, col.value_unit);
    if (!input.every(compatible) || (output && !compatible(output))) return;
    const closedDomain = commonClosedDomain(input.map((c) => c.ordered_values));
    if (closedDomain && !closedDomain.length) return;
    // Merging two grouped results requires one order for the shared key.
    const commonOrder = input.every((c) => sameOrder(c.ordered_values, col.ordered_values));
    const option: CrystalDimensionOption = {
      key,
      title: output?.title ?? col.title,
      scalar: col.scalar,
      groupable: input.every((c) => c.groupable !== false) && commonOrder,
      ...(col.value_unit && { value_unit: col.value_unit }),
      ...(col.ordered_values && commonOrder && { ordered_values: col.ordered_values }),
    };
    return { option, categorical, order: col.display_order ?? 100, sourceIds };
  }
  return { active, field };
}

export function filterSourceIds(
  graphs: Graph[],
  sources: readonly CardSourceMeta[],
  columns: OutputColumn[],
  key: string,
): string[] {
  return analysisFields(graphs, sources, columns)?.field(key)?.sourceIds ?? [];
}

/** Filters an ordered list of hierarchy column names to the caller's allowed column set. */
export function projectHierarchyLevels(
  levels: readonly string[],
  allowedColumns: ReadonlySet<string>,
): string[] {
  return levels.filter((col) => allowedColumns.has(col));
}

/**
 * Projects catalog hierarchies onto an allowed column set, retaining only hierarchies with at
 * least 2 surviving levels and trimming `level_tiers` to the surviving levels.
 */
export function projectHierarchies(
  catalogHierarchies: Readonly<Record<string, DimensionHierarchySpec>> | undefined,
  allowedColumns: ReadonlySet<string>,
): CardHierarchy[] {
  if (!catalogHierarchies) return [];
  const hierarchies: CardHierarchy[] = [];
  for (const [id, spec] of Object.entries(catalogHierarchies)) {
    const levels = projectHierarchyLevels(spec.levels, allowedColumns);
    if (levels.length < 2) continue;
    const tierEntries = spec.level_tiers
      ? levels.flatMap((col) => {
          const tier = own(spec.level_tiers!, col);
          return tier ? [[col, tier] as const] : [];
        })
      : [];
    const trimmedCoarser = spec.levels[0] !== levels[0];
    hierarchies.push({
      id,
      title: spec.title,
      levels,
      ...(tierEntries.length > 0 && { level_tiers: Object.fromEntries(tierEntries) }),
      ...(trimmedCoarser && { trimmed_coarser: true }),
    });
  }
  return hierarchies;
}

/** Organization narrowing reaches every scan, including secondary reads outside the counted population. */
export function graphOrgSources(graphs: readonly Graph[]) {
  return orgScopeSources(
    graphs.flatMap((graph) => graph.nodes.flatMap(({ scan }) => (scan ? [scan.source] : []))),
  );
}

export function analysisControls(
  graphs: Graph[],
  sources: readonly CardSourceMeta[],
  columns: OutputColumn[],
  catalogHierarchies?: Readonly<Record<string, DimensionHierarchySpec>>,
): CardContext {
  const analysis = analysisFields(graphs, sources, columns);
  if (!analysis) return { dimensions: [], org_hierarchy: [], membership_only: false };
  const { active, field } = analysis;
  const names = new Set(active.flatMap((s) => s.columns.map((c) => c.name)));
  const fields = [...names].flatMap((key) => field(key) ?? []);
  let groups = new Set(fields.filter((f) => f.option.groupable).map((f) => f.option.key));
  for (const graph of graphs) groups = groupKeys(graph, groups);
  for (const { option } of fields) option.groupable = groups.has(option.key);
  const dimensions = fields
    .sort(
      (a, b) =>
        Number(b.option.groupable) - Number(a.option.groupable) ||
        Number(b.categorical) - Number(a.categorical) ||
        a.order - b.order ||
        a.option.title.localeCompare(b.option.title, "zh-CN"),
    )
    .map((f) => f.option);
  const hierarchies = projectHierarchies(catalogHierarchies, groups);
  const org_hierarchy =
    active
      .map((s) => projectHierarchyLevels(s.org_hierarchy ?? [], groups))
      .toSorted((a, b) => b.length - a.length)[0] ?? [];
  return {
    dimensions,
    org_sources: graphOrgSources(graphs),
    org_hierarchy,
    ...(hierarchies.length > 0 && { hierarchies }),
    membership_only: active.some((s) => s.privacy_tier === "strict_anonymous"),
  };
}
