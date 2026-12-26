import { topoSort, nodeInputs, type AnalysisUnit, type UnitResolver } from "./ir.ts";

export const MAX_CALL_DEPTH = 8;

export function unitAcceptsGrouping(unit: AnalysisUnit) {
  const reachable = new Set([unit.output]);
  for (const node of topoSort(unit).order.reverse()) {
    if (!reachable.has(node.id)) continue;
    if (
      ("with_group_by" in node && node.with_group_by) ||
      ("pass_group_by" in node && node.pass_group_by) ||
      ("on_group_by" in node && node.on_group_by) ||
      (node.op === "call" && node.group_by === "group_by")
    )
      return true;
    for (const input of nodeInputs(node)) reachable.add(input);
  }
  return false;
}

// Each surviving group key remembers its names through projections. A second aggregation
// establishes a fresh grain, so e.g. a month used only to compute an average is not retained.
type Axes = Map<string, readonly string[]>;

export function groupingOf(registry: UnitResolver) {
  const memo = new Map<AnalysisUnit, Axes>();
  function output(unit: AnalysisUnit, path: string[], groups: string[] = []): Axes {
    if (!groups.length && memo.has(unit)) return memo.get(unit)!;
    // Linkage owns diagnostics for recursion and broken references.
    if (path.includes(unit.id) || path.length >= MAX_CALL_DEPTH) return new Map();
    const steps = new Map<string, Axes>();
    for (const node of topoSort(unit).order) {
      let axes: Axes;
      switch (node.op) {
        case "scan":
          axes = new Map();
          break;
        case "aggregate":
        case "survey_summarize":
          axes = new Map(
            [...(node.with_group_by ? groups : []), ...node.group_by].map((k) => [k, [k]]),
          );
          break;
        case "select": {
          axes = new Map();
          const input = steps.get(node.input)!;
          for (const key of node.pass_group_by ? groups : [])
            if (input.has(key)) axes.set(key, input.get(key)!);
          for (const { column, as } of node.columns) {
            const names = input.get(column);
            if (names) axes.set(as ?? column, as ? [...names, as] : names);
          }
          break;
        }
        case "join":
          axes = new Map(steps.get(node.left));
          if (node.join_type !== "semi" && node.join_type !== "anti")
            for (const [key, names] of steps.get(node.right)!) {
              const name = (node.right_prefix ?? "") + key;
              if (!axes.has(name)) axes.set(name, node.right_prefix ? [name] : names);
            }
          break;
        case "union": {
          const branches = node.inputs.map((id) => steps.get(id)!);
          axes = new Map([...branches[0]!].filter(([key]) => branches.every((b) => b.has(key))));
          break;
        }
        case "call": {
          const callee = registry.resolve(node.unit_id, node.version);
          axes = callee
            ? output(
                callee,
                [...path, unit.id],
                node.group_by === "group_by" ? groups : node.group_by,
              )
            : new Map();
          break;
        }
        default:
          axes = steps.get(node.input)!;
      }
      steps.set(node.id, axes);
    }
    const result = steps.get(unit.output) ?? new Map();
    if (!groups.length) memo.set(unit, result);
    return result;
  }
  return (unit: AnalysisUnit) => new Set([...output(unit, []).values()].flat());
}

/** Bind only the requested axes not already present at this metric boundary. */
export function additionalGroups(value: string[], fixed?: ReadonlySet<string>) {
  return fixed?.size ? value.filter((key) => !fixed.has(key)) : value;
}
