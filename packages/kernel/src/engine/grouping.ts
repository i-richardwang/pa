import { own } from "../protocol/types.ts";
import {
  topoSort,
  validDimensions,
  type AnalysisUnit,
  type CallNode,
  type UnitResolver,
} from "./ir.ts";

export const MAX_CALL_DEPTH = 8;

// Each surviving group key remembers its names through projections. A second aggregation
// establishes a fresh grain, so e.g. a month used only to compute an average is not retained.
type Axes = Map<string, readonly string[]>;

export function groupingOf(registry: UnitResolver) {
  const memo = new Map<AnalysisUnit, Axes>();
  function output(
    unit: AnalysisUnit,
    path: string[],
    bindings = new Map<string, string[]>(),
  ): Axes {
    if (!bindings.size && memo.has(unit)) return memo.get(unit)!;
    // Linkage owns diagnostics for recursion and broken references.
    if (path.includes(unit.id) || path.length >= MAX_CALL_DEPTH) return new Map();
    const steps = new Map<string, Axes>();
    const by = (param?: string) => (param && bindings.get(param)) || [];
    for (const node of topoSort(unit).order) {
      let axes: Axes;
      switch (node.op) {
        case "scan":
          axes = new Map();
          break;
        case "aggregate":
        case "survey_summarize":
          axes = new Map([...by(node.group_by_param), ...node.group_by].map((k) => [k, [k]]));
          break;
        case "select": {
          axes = new Map();
          const input = steps.get(node.input)!;
          for (const key of by(node.columns_param))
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
          axes = callee ? output(callee, [...path, unit.id], argumentsOf(node, callee)) : new Map();
          break;
        }
        default:
          axes = steps.get(node.input)!;
      }
      steps.set(node.id, axes);
    }
    const result = steps.get(unit.output) ?? new Map();
    if (!bindings.size) memo.set(unit, result);
    return result;

    // Only literals (including omitted arguments with defaults) are fixed in the caller.
    function argumentsOf(call: CallNode, callee: AnalysisUnit) {
      const fixed = new Map<string, string[]>();
      for (const def of callee.params) {
        if (def.type !== "dimensions") continue;
        const arg = own(call.args, def.name);
        const cols =
          arg?.kind === "param"
            ? by(arg.name)
            : arg?.kind === "dimensions"
              ? arg.columns
              : def.default;
        if (validDimensions(cols) && cols.length) fixed.set(def.name, cols);
      }
      return fixed;
    }
  }
  return (unit: AnalysisUnit) => new Set([...output(unit, []).values()].flat());
}

/** Bind only the requested axes not already present at this metric boundary. */
export function additionalGroups(value: string[], fixed?: ReadonlySet<string>) {
  return fixed?.size ? value.filter((key) => !fixed.has(key)) : value;
}
