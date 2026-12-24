import { own } from "../protocol/types.ts";
import type { CheckedNode } from "./check_context.ts";
import type { MeasureSpec } from "./ir.ts";
import type { ColumnType } from "./types.ts";

/** An output column's title; an untitled primary measure goes by its unit's. */
export const outputTitle = (
  key: string,
  column: ColumnType,
  unit: { title: string; primary_measure?: string },
): string =>
  column.role === "measure" && column.title === key && key === unit.primary_measure
    ? unit.title
    : column.title;

const named = (item: { title?: string } | undefined) => !!item?.title?.trim();

/** Leaf measures of `m` that nobody named, by the path that leads to each. */
function unnamedLeaves(m: MeasureSpec, path: string): string[] {
  if (m.op !== "safe_ratio") return named(m) ? [] : [path];
  return [
    ...unnamedLeaves(m.numerator, `${path}.numerator`),
    ...unnamedLeaves(m.denominator, `${path}.denominator`),
  ];
}

interface MeasureAt {
  node_id: string;
  measure: string;
}

/**
 * Measures an official metric may not leave unnamed: every aggregate its own steps compute on the
 * way to the output, and every measure it puts out. A called unit answers for its own names.
 */
export function unnamedMeasures(nodes: readonly CheckedNode[], output: CheckedNode): MeasureAt[] {
  const byId = new Map(nodes.map((c) => [c.node.id, c]));

  /** Where the output column `key` of node `id` is still to be named, if nothing on its way does. */
  function unnamedOutput(id: string, key: string): MeasureAt | undefined {
    const { alias_of, join, node } = byId.get(id)!;
    if (alias_of) return undefined;
    const given = (item: { title?: string } | undefined) =>
      named(item) ? undefined : { node_id: id, measure: key };
    switch (node.op) {
      case "scan":
      case "call":
        return undefined;
      case "aggregate":
      case "survey_summarize":
        return own(node.measures, key) && given(own(node.measures, key));
      case "derive":
      case "window": {
        const item = own<{ title?: string }>(
          node.op === "derive" ? node.columns : node.functions,
          key,
        );
        return item ? given(item) : unnamedOutput(node.input, key);
      }
      case "select": {
        const item = node.columns.find((x) => (x.as ?? x.column) === key);
        if (item?.title !== undefined) return given(item);
        return unnamedOutput(node.input, item?.column ?? key);
      }
      case "join": {
        const right = join?.right_columns.find((x) => x.to === key);
        return right ? unnamedOutput(node.right, right.from) : unnamedOutput(node.left, key);
      }
      case "union":
        return node.inputs.map((input) => unnamedOutput(input, key)).find(Boolean);
      default:
        return unnamedOutput(node.input, key);
    }
  }

  const aggregates = nodes.flatMap(({ node, origin }) =>
    !origin && (node.op === "aggregate" || node.op === "survey_summarize")
      ? Object.entries(node.measures).flatMap(([key, m]) =>
          unnamedLeaves(m, key).map((measure) => ({ node_id: node.id, measure })),
        )
      : [],
  );
  const outputs = Object.entries(output.type.columns).flatMap(([key, { role }]) =>
    role === "measure" ? (unnamedOutput(output.node.id, key) ?? []) : [],
  );
  const found = [...aggregates, ...outputs].map((x) => [`${x.node_id}.${x.measure}`, x] as const);
  return [...new Map(found).values()];
}
