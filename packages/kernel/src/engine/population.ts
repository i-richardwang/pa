// The population anchor: who a relation's rows stand for, and where a condition on each column must
// hold to narrow them. `typeCheck` proves it once per node from the checked layers, so later stages
// never re-derive membership from the untyped graph.

import type { ColumnOrigin, DefinedGraph, NodeCheck, PopulationCohort } from "./check_context.ts";
import type { JoinKeyPair } from "./ir.ts";
import { own } from "../protocol/types.ts";

type Lineage = PopulationCohort["lineage"];

/**
 * An entity left, semi or anti join: its right side describes the left side's individuals without
 * deciding who is counted, in step with `checkJoin` keeping the left primary key and drill base.
 */
export const observesOutcome = (c: NodeCheck): boolean =>
  c.node.op === "join" && c.node.join_type !== "inner" && c.type.layer === "entity";

/** Where a condition on `column` must hold; empty when it is no source value, `undefined` if unknown. */
export const originsOf = (p: PopulationCohort, column: string): ColumnOrigin[] | undefined =>
  own(p.lineage, column) ?? own(p.folded, column);

/** Menu discovery and filter injection must agree on which populations a condition reaches. */
export function filterPlacement(
  graph: Pick<DefinedGraph, "output" | "output_columns">,
  key: string,
) {
  const cohorts = graph.output.population;
  const targets = cohorts.map((cohort) => originsOf(cohort, key));
  const unreached = cohorts.filter((_, i) => !targets[i]?.length);
  const slices = graph.output_columns.some((c) => c.role === "dimension" && c.key === key);
  return { targets, unreached, slices };
}

/** Puts a node's output columns over `earlier`; one without a source hides any namesake below it. */
function named(
  c: NodeCheck,
  earlier: Lineage,
  source: (column: string) => ColumnOrigin[] | undefined,
): Lineage {
  const visible = Object.keys(c.type.columns).map((name) => [name, source(name) ?? []]);
  return { ...earlier, ...Object.fromEntries(visible) };
}

/**
 * Lineage above a node that picks, ranks or combines the rows of each partition. A condition on a
 * partition column takes or leaves whole partitions, so it still holds upstream. One on any other
 * column would change what the node computes, so it holds only `after` the node, on the column's own
 * value there; a column that is gone by then cannot be conditioned any more.
 */
function partitioned(c: NodeCheck, lineage: Lineage, partition: string[], after: boolean): Lineage {
  const visible = Object.keys(c.input_types[0]!.columns);
  // A column projected away may still be there under another name; a partition column wins.
  const copies = new Map([...visible, ...partition].map((n) => [JSON.stringify(lineage[n]), n]));
  const moved = ([name, origins]: [string, ColumnOrigin[]]): [string, ColumnOrigin[]] => {
    const as = visible.includes(name) ? name : copies.get(JSON.stringify(origins));
    if (!origins.length || as === undefined) return [name, []];
    if (partition.includes(as)) return [name, origins];
    if (!after) return [name, []];
    const fields = origins.flatMap((origin) => origin.fields ?? [origin]);
    return [name, [{ node: c.node.id, column: as, fields }]];
  };
  return Object.fromEntries(Object.entries(lineage).map(moved));
}

/** Input column each right-side output column of a cohort join stands for, equated keys included. */
const rightColumns = (on: JoinKeyPair[], c: NodeCheck): Map<string, string> =>
  new Map([
    ...on.map((p) => [p.left, p.right] as const),
    ...c.join!.right_columns.map(({ from, to }) => [to, from] as const),
  ]);

/** Populations of a checked node given those of its inputs, in `nodeInputs` order. */
export function populationOf(c: NodeCheck, inputs: PopulationCohort[][]): PopulationCohort[] {
  const { node, type } = c;
  const each = (lineageOf: (p: PopulationCohort) => Lineage) =>
    inputs[0]!.map((p) => ({ ...p, lineage: lineageOf(p) }));
  const inherits = (p: PopulationCohort, lineage = p.lineage) =>
    named(c, lineage, (name) =>
      own(c.input_types[0]!.columns, name) ? own(lineage, name) : undefined,
    );
  switch (node.op) {
    case "scan":
    case "survey_summarize": {
      const read = (column: string) => [{ node: node.id, column }];
      const source = Object.fromEntries(
        Object.keys(c.scan!.source.columns).map((name) => [name, read(name)]),
      );
      if (node.op === "scan")
        return [{ reads: [node.id], lineage: named(c, source, read), folded: {} }];
      const lineage = named(c, {}, (name) =>
        type.columns[name]!.role === "dimension" ? read(name) : undefined,
      );
      return [{ reads: [node.id], lineage, folded: source }];
    }
    case "select": {
      const from = new Map(node.columns.map((item) => [item.as ?? item.column, item.column]));
      return each((p) => named(c, p.lineage, (name) => own(p.lineage, from.get(name)!)));
    }
    case "dedupe":
    case "window":
      return each((p) => inherits(p, partitioned(c, p.lineage, node.partition_by, true)));
    case "sort_limit":
      return node.limit ? each((p) => partitioned(c, p.lineage, [], true)) : inputs[0]!;
    case "aggregate":
      if (type.layer === "entity")
        return each((p) => {
          const kept = partitioned(c, p.lineage, node.group_by, false);
          return named(c, kept, (name) =>
            node.group_by.includes(name) ? own(kept, name) : undefined,
          );
        });
      return inputs[0]!.map((p) => ({
        ...p,
        lineage: named(c, {}, (name) =>
          node.group_by.includes(name) ? own(p.lineage, name) : undefined,
        ),
        folded: { ...p.folded, ...p.lineage },
      }));
    case "join": {
      if (observesOutcome(c)) return each((p) => inherits(p));
      const from = rightColumns(node.on, c);
      const ofRight = (p: PopulationCohort) => (name: string) => own(p.lineage, from.get(name)!);
      if (type.layer === "cohort")
        return [
          ...each((p) => inherits(p)),
          ...inputs[1]!.map((p) => ({ ...p, lineage: named(c, p.lineage, ofRight(p)) })),
        ];
      const [left, right] = [inputs[0]![0]!, inputs[1]![0]!];
      const lineage = named(c, { ...right.lineage, ...left.lineage }, (name) =>
        own(c.input_types[0]!.columns, name) ? own(left.lineage, name) : ofRight(right)(name),
      );
      return [{ reads: [...new Set([...left.reads, ...right.reads])], lineage, folded: {} }];
    }
    case "union": {
      // `distinct` merges rows by their visible columns, whatever else told them apart.
      const branches = inputs.flat().map((p) => ({
        ...p,
        lineage: Object.fromEntries(
          Object.entries(p.lineage).map(([name, origins]) => [
            name,
            node.mode === "all" || own(type.columns, name) ? origins : [],
          ]),
        ),
      }));
      if (type.layer === "cohort") return branches;
      const shared = Object.keys(branches[0]!.lineage).filter((name) =>
        branches.every((p) => own(p.lineage, name)),
      );
      const lineage = Object.fromEntries(
        shared.map((name) => {
          const origins = branches.map((p) => p.lineage[name]!);
          return [name, origins.every((o) => o.length) ? origins.flat() : []];
        }),
      );
      const reads = [...new Set(branches.flatMap((p) => p.reads))];
      return [{ reads, lineage, folded: {} }];
    }
    default:
      return each((p) => inherits(p));
  }
}
