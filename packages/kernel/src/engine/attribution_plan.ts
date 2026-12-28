import {
  type Definition,
  formulaRoot,
  degenerateTerms,
  scalarOperand,
} from "../protocol/reading.ts";
import { buildDefinition } from "./definition.ts";
import { own } from "../protocol/types.ts";
import type { CheckedGraph } from "./check_context.ts";
import {
  type AnalysisUnit,
  type Expr,
  type GraphNode,
  type MeasureSpec,
  nodeInputs,
  primaryInput,
  parseUnit,
} from "./ir.ts";

export const RATIO_PARTS = {
  numerator: "attribution_numerator",
  denominator: "attribution_denominator",
} as const;
interface Parts<T> {
  numerator: T;
  denominator: T;
}
interface Edit {
  unit: AnalysisUnit;
  step: string;
  selects: string[];
}
type RatioSpec = {
  kind: "weighted_ratio";
  path: Edit[];
  denominator_title: string;
} & (({ level: "expression" } & Parts<Expr>) | ({ level: "aggregate" } & Parts<MeasureSpec>));
export type SupportedAttributionPlan = RatioSpec | { kind: "additive"; signed: boolean };
export type AttributionPlan = SupportedAttributionPlan | { kind: "unsupported" };
const unsupported = { kind: "unsupported" } as const;
const additive = (signed = false): AttributionPlan => ({ kind: "additive", signed });
const summable = (m: MeasureSpec) =>
  m.op === "count" || m.op === "count_distinct" || m.op === "sum";
const numeric = (e: Expr): e is Expr & { kind: "lit"; value: number } =>
  e.kind === "lit" && typeof e.value === "number";

function operand(e: Expr) {
  const literal = (x: Expr) => (x.kind === "lit" ? x.value : undefined);
  if (e.kind === "coalesce") return scalarOperand(e.kind, e.args, literal);
  if (e.kind === "case_when")
    return scalarOperand<Expr>(
      e.kind,
      [...e.branches.flatMap((b) => [b.when, b.result]), e.else ?? { kind: "lit", value: null }],
      literal,
    );
  if (e.kind === "binary") return scalarOperand(e.op, [e.left, e.right], literal);
}

function quotient(e: Expr): Parts<Expr> | undefined {
  const input = operand(e);
  const inner = input && quotient(input);
  if (e.kind !== "binary") return inner;
  const { left, right, op } = e;
  if (op === "/" || op === "safe_div") {
    if (!inner) return { numerator: left, denominator: right };
    return { ...inner, numerator: { ...e, left: inner.numerator } };
  }
  if (!inner) return;
  const onLeft = input === right;
  const constant = onLeft ? left : right;
  const term: Expr =
    op === "*" ? constant : { kind: "binary", op: "*", left: constant, right: inner.denominator };
  return {
    ...inner,
    numerator: {
      ...e,
      left: onLeft ? term : inner.numerator,
      right: onLeft ? inner.numerator : term,
    },
  };
}

export function attributionPlan(
  graph: CheckedGraph,
  measure: string,
  reading: Definition = buildDefinition(graph, [measure]),
): AttributionPlan {
  const formula = reading.measures[0]?.formula;
  if (!formula) return unsupported;
  const root = formulaRoot(reading, formula);
  if (degenerateTerms(root).some((t) => t.term === root)) return unsupported;
  const nodes = new Map(graph.nodes.map((n) => [n.node.id, n]));
  const consumers = new Map<string, number>();
  for (const { node } of graph.nodes)
    for (const key of nodeInputs(node)) consumers.set(key, (consumers.get(key) ?? 0) + 1);
  function visit(id: string, key: string, selects: string[]): AttributionPlan {
    const plan = trace(id, key, selects);
    // A new column on a shared relation would escape into branches outside the selected path.
    return plan.kind === "weighted_ratio" && (consumers.get(id) ?? 0) > 1 ? unsupported : plan;
  }
  function trace(id: string, key: string, selects: string[]): AttributionPlan {
    const checked = nodes.get(id);
    if (!checked) return unsupported;
    const { origin, alias_of, input_types, linked } = checked;
    // The checked ids follow the instantiated call. Edits must use its author's unbound parameters.
    const unit = origin?.authored_unit ?? graph.unit;
    const step = origin?.authored_step ?? id;
    const node = unit.nodes.find((n) => n.id === step)!;
    const edit = { unit, step, selects };
    if (alias_of) {
      const inner = visit(alias_of, key, []);
      return inner.kind === "weighted_ratio" ? { ...inner, path: [edit, ...inner.path] } : inner;
    }
    const input = input_types[0];
    const ratio = { kind: "weighted_ratio" as const, path: [edit] };
    const source = primaryInput(linked)!;
    switch (node.op) {
      case "filter":
      case "sort_limit":
        return visit(source, key, selects);
      case "select": {
        const col = node.columns.find((c) => (c.as ?? c.column) === key);
        return col ? visit(source, col.column, [...selects, step]) : unsupported;
      }
      case "join": {
        if (linked.op !== "join") return unsupported;
        const right = checked.join?.right_columns.find((c) => c.to === key);
        if (!right) return visit(linked.left, key, selects);
        const plan = visit(linked.right, right.from, selects);
        return plan.kind === "weighted_ratio" && node.right_prefix ? unsupported : plan;
      }
      case "derive": {
        const expr = own(node.columns, key)?.expr;
        if (!expr || expr.kind === "col") return visit(source, expr?.name ?? key, selects);
        function linear(e: Expr): AttributionPlan {
          if (e.kind === "col") return visit(source, e.name, []);
          if (
            e.kind === "coalesce" &&
            e.args.slice(1).every((x) => x.kind === "lit" && x.value === 0)
          )
            return linear(e.args[0]!);
          if (e.kind !== "binary") return unsupported;
          const input = operand(e);
          if (input && e.op !== "+" && e.op !== "-") return linear(input);
          if (e.op !== "+" && e.op !== "-") return unsupported;
          const a = linear(e.left),
            b = linear(e.right);
          return a.kind === "additive" && b.kind === "additive"
            ? additive(e.op === "-" || a.signed || b.signed)
            : unsupported;
        }
        const parts = quotient(expr);
        if (parts && numeric(parts.denominator)) {
          if (parts.denominator.value === 0) return unsupported;
          const plan = linear(parts.numerator);
          return plan.kind === "additive" ? plan : unsupported;
        }
        if (!parts) {
          const plan = linear(expr);
          return plan.kind === "additive" ? plan : unsupported;
        }
        if (
          linear(parts.denominator).kind !== "additive" ||
          linear(parts.numerator).kind !== "additive"
        )
          return unsupported;
        const den = parts.denominator;
        const title = den.kind === "col" ? input?.columns[den.name]?.title : undefined;
        return { ...ratio, level: "expression", ...parts, denominator_title: title ?? "分母合计" };
      }
      case "aggregate":
      case "survey_summarize": {
        if (!("with_group_by" in linked && linked.with_group_by)) return unsupported;
        const m = own(node.measures, key);
        if (!m) return unsupported;
        if (m.op === "safe_ratio") {
          const { numerator, denominator } = m;
          if (!summable(numerator) || !summable(denominator)) return unsupported;
          const field =
            "column" in denominator &&
            denominator.column &&
            input?.columns[denominator.column]?.title;
          const label =
            denominator.op === "sum"
              ? field
              : denominator.op === "count_distinct"
                ? "去重计数"
                : "记录数";
          return {
            ...ratio,
            level: "aggregate",
            numerator,
            denominator,
            denominator_title: denominator.title || label || "分母合计",
          };
        }
        if (
          node.op === "aggregate" &&
          input?.layer === "cohort" &&
          (m.op === "avg" || (m.op === "sum" && nodes.get(source)?.node.op !== "scan"))
        ) {
          const inner = visit(source, m.column, []);
          return inner.kind === "additive" ? inner : unsupported;
        }
        if (summable(m)) return additive();
        if (node.op !== "aggregate" || m.op !== "avg" || input?.layer !== "entity")
          return unsupported;
        const { column, where } = m;
        const denominator_title = `有${input.columns[column]!.title}记录数`;
        return {
          ...ratio,
          level: "aggregate",
          denominator_title,
          numerator: { op: "sum", column, where, title: "合计" },
          denominator: { op: "count", column, where, title: denominator_title },
        };
      }
      default:
        return unsupported;
    }
  }
  const plan = visit(graph.output.node.id, measure, []);
  if (
    plan.kind === "weighted_ratio" &&
    graph.nodes.some(({ type }) => Object.values(RATIO_PARTS).some((key) => own(type.columns, key)))
  )
    return unsupported;
  return plan;
}

export function withRatioParts(
  ratio: RatioSpec,
  register: (unit: AnalysisUnit) => AnalysisUnit,
): AnalysisUnit {
  const added = <T>(numerator: T, denominator: T) => ({
    [RATIO_PARTS.numerator]: numerator,
    [RATIO_PARTS.denominator]: denominator,
  });
  function rewrite(index: number): AnalysisUnit {
    const { unit, step, selects } = ratio.path[index]!;
    const nodes = unit.nodes.map((node): GraphNode => {
      if (node.op === "select" && selects.includes(node.id))
        return {
          ...node,
          columns: [...node.columns, ...Object.values(RATIO_PARTS).map((column) => ({ column }))],
        };
      if (node.id !== step) return node;
      if (node.op === "call") {
        const nested = rewrite(index + 1);
        return { ...node, unit_id: nested.id, version: nested.version };
      }
      if (node.op === "derive" && ratio.level === "expression")
        return {
          ...node,
          columns: {
            ...node.columns,
            ...added(
              { expr: ratio.numerator, title: "分子" },
              { expr: ratio.denominator, title: ratio.denominator_title },
            ),
          },
        };
      if (
        (node.op === "aggregate" || node.op === "survey_summarize") &&
        ratio.level === "aggregate"
      )
        return {
          ...node,
          measures: { ...node.measures, ...added(ratio.numerator, ratio.denominator) },
        };
      return node;
    });
    const { lineage: _, assertions: _a, invariants: _i, ...definition } = unit;
    return register(parseUnit({ ...definition, nodes, status: "draft", space: "personal" }));
  }
  return rewrite(0);
}
