// The population anchor: who a relation's rows stand for. `typeCheck` proves it once per node from
// the checked layers, so later stages never re-derive membership from the untyped graph.

import type { NodeCheck, PopulationCohort } from "./check_context.ts";
import { own } from "../protocol/types.ts";

const entityJoin = (c: NodeCheck) =>
  c.node.op === "join" && c.input_types.every((t) => t.layer === "entity");

/**
 * The input a node only observes outcomes from: the right side of an entity left, semi or anti
 * join describes the left side's individuals without deciding who is counted, in step with
 * `checkJoin` keeping the left primary key and drill base.
 */
export function outcomeInput(c: NodeCheck): string | undefined {
  const n = c.node;
  return n.op === "join" && entityJoin(c) && n.join_type !== "inner" ? n.right : undefined;
}

function carried(
  from: PopulationCohort,
  names: Iterable<readonly [to: string, source: string]>,
): PopulationCohort["lineage"] {
  const out: PopulationCohort["lineage"] = {};
  for (const [to, source] of names) {
    const origins = own(from.lineage, source);
    if (origins) out[to] = origins;
  }
  return out;
}

/** Population of a checked node given the populations of its inputs, in `nodeInputs` order. */
export function populationOf(c: NodeCheck, inputs: PopulationCohort[][]): PopulationCohort[] {
  const { node, type } = c;
  const columns = Object.keys(type.columns);
  const same = columns.map((name) => [name, name] as const);
  const read = (names: string[]): PopulationCohort[] => [
    {
      reads: [node.id],
      columns,
      lineage: Object.fromEntries(names.map((column) => [column, [{ read: node.id, column }]])),
      total: false,
    },
  ];
  if (node.op === "scan") return read(columns);
  if (node.op === "survey_summarize") {
    const total = !node.group_by.length && !node.group_by_param;
    const [cube] = read(columns.filter((name) => type.columns[name]!.role === "dimension"));
    return [{ ...cube!, total }];
  }
  if (node.op === "join" && !entityJoin(c)) return inputs.flat();
  if (type.layer === "cohort" && node.op !== "aggregate") return inputs.flat();
  const [first] = inputs[0]!;
  switch (node.op) {
    case "aggregate": {
      const total = !node.group_by.length && !node.group_by_param;
      if (type.layer === "cohort")
        return inputs[0]!.map((p) => ({ ...p, total: p.total || total }));
      return [{ ...first!, columns, lineage: carried(first!, same) }];
    }
    case "select":
      return [
        {
          ...first!,
          columns,
          lineage: carried(
            first!,
            node.columns.map((item) => [item.as ?? item.column, item.column] as const),
          ),
        },
      ];
    case "join": {
      const [right] = inputs[1]!;
      const renamed = c.join!.right_columns.map(({ from, to }) => [to, from] as const);
      return [
        {
          ...first!,
          columns,
          lineage: {
            ...(node.join_type === "inner" && carried(right!, renamed)),
            ...carried(first!, same),
          },
          total: first!.total || (node.join_type === "inner" && right!.total),
        },
      ];
    }
    case "union": {
      const all = inputs.map(([p]) => p!);
      const lineage: PopulationCohort["lineage"] = {};
      for (const name of columns) {
        const origins = all.map((p) => own(p.lineage, name));
        if (origins.every((o) => o)) lineage[name] = origins.flatMap((o) => o!);
      }
      return [
        {
          reads: [...new Set(all.flatMap((p) => p.reads))],
          columns,
          lineage,
          total: all.some((p) => p.total),
        },
      ];
    }
    default:
      return [{ ...first!, columns, lineage: carried(first!, same) }];
  }
}
