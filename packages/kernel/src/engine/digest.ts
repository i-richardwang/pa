// The identity of a unit: two fingerprints that say what it computes and how it is called. Pins,
// caches, definition trees and diffs all compare these, so they never disagree about a change.
//
// A step is fingerprinted by its operator's own fields and by the fingerprints of its inputs. Step
// ids, labels, titles and the order steps are written in therefore say nothing, and a called unit
// counts as the steps it stands for. A field added to an operator counts until it is left out here.

import { createHash } from "node:crypto";
import type { Fp } from "../protocol/reading.ts";
import { canonical, isRecord, type ValueUnit } from "../protocol/schema_primitives.ts";
import { KernelError, own, type KernelDiagnostic } from "../protocol/types.ts";
import type { Catalog } from "./catalog.ts";
import type { DefinedGraph } from "./check_context.ts";
import {
  type AnalysisUnit,
  type BinaryOp,
  type DerivedColumn,
  type Expr,
  type GraphNode,
  type MeasureSpec,
  type UnitResolver,
  withLegacyUnit,
} from "./ir.ts";
import { linkCalls, primaryMeasureOf, type LinkedNode } from "./linker.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Short content hash of anything JSON holds; key order says nothing. */
export const fingerprint = (content: unknown): Fp => sha256(canonical(content)).slice(0, 16);

/** The parts of a chain of `op`, as `a AND b AND c` has three. */
export const operands = (e: Expr, op: BinaryOp): Expr[] =>
  e.kind === "binary" && e.op === op ? [...operands(e.left, op), ...operands(e.right, op)] : [e];

const MIRRORED: Partial<Record<BinaryOp, BinaryOp>> = {
  eq: "eq",
  neq: "neq",
  gt: "lt",
  gte: "lte",
  lt: "gt",
  lte: "gte",
};
const isConstant = ({ kind }: Expr) => kind === "lit" || kind === "param";
/** `3 <= x` as `x >= 3`: what is compared comes before what it is compared to. */
export function compared<T extends Extract<Expr, { kind: "binary" }>>(e: T): T {
  const op = MIRRORED[e.op];
  return op && isConstant(e.left) && !isConstant(e.right)
    ? { ...e, op, left: e.right, right: e.left }
    : e;
}

/** Machine-independent logical table mapping: keeps relative paths intact and strips publication prefixes from absolute paths. */
function stableTableRef(ref: string): string {
  const normalized = ref.replaceAll("\\", "/");
  const absolute = normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized);
  if (!absolute) return normalized;
  const versioned = /^.*?\/versions\/[^/]+\/(.+)$/.exec(normalized);
  if (versioned) return versioned[1]!;
  return normalized.split("/").at(-1)!;
}

/**
 * What a source promises its readers. Storage types are verified facts of the data, and titles and
 * the like only present it, so neither counts.
 */
export function sourceFingerprint(catalog: Catalog, id: string): Fp {
  const spec = own(catalog.sources, id);
  if (!spec) return fingerprint([id, null]);
  const {
    logical_table_ref,
    table_ref,
    columns,
    title: _,
    description: _desc,
    default_predicate,
    ...rest
  } = spec;
  const promised = Object.entries(columns).map(([name, column]) => {
    // Annotating an existing physical column must not invalidate every query on its source.
    const {
      physical_type,
      title,
      description,
      hidden,
      groupable,
      display_order,
      value_unit,
      ...c
    } = column;
    return [name, c];
  });
  return fingerprint({
    ...rest,
    ...(default_predicate && { default_predicate: exprContent(default_predicate) }),
    table_ref: logical_table_ref ?? stableTableRef(table_ref),
    columns: Object.fromEntries(promised),
  });
}

const unordered = (parts: readonly unknown[]) => parts.map(canonical).toSorted();

/** An expression as content: conditions joined by AND or OR, and the values of a set, have no order. */
function exprContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(exprContent);
  if (!isRecord(value)) return value;
  const e = value as Expr;
  if (e.kind === "binary" && (e.op === "and" || e.op === "or"))
    return { [e.op]: unordered(operands(e, e.op).map(exprContent)) };
  const written = e.kind === "binary" ? compared(e) : value;
  const content = Object.entries(written).map(([key, v]) => [key, exprContent(v)]);
  if (value.kind !== "in_set") return Object.fromEntries(content);
  return {
    ...Object.fromEntries(content),
    values: unordered((value.values as Expr[]).map(exprContent)),
  };
}

const each = <T>(record: Record<string, T>, content: (item: T) => unknown) =>
  Object.fromEntries(Object.entries(record).map(([key, item]) => [key, content(item)]));

/** The unit of the raw number belongs to its meaning. Its display scale goes with the title. */
export const rawUnit = (unit: ValueUnit) =>
  typeof unit === "object" ? { symbol: unit.symbol } : unit;
const untitled = <T extends { title?: string; value_unit?: ValueUnit }>({
  title: _,
  ...item
}: T) => (item.value_unit ? { ...item, value_unit: rawUnit(item.value_unit) } : item);
const derivedContent = (def: DerivedColumn) => ({ ...untitled(def), expr: exprContent(def.expr) });

function measureContent(m: MeasureSpec): unknown {
  const rest = untitled(m);
  if (m.op === "safe_ratio")
    return {
      ...rest,
      numerator: measureContent(m.numerator),
      denominator: measureContent(m.denominator),
    };
  return { ...rest, ...(m.where && { where: exprContent(m.where) }) };
}

function nodeContent(
  node: GraphNode,
  input: (id: string) => Fp,
  source: (id: string) => Fp,
): Record<string, unknown> {
  const { id: _, label: _named, legacy_unit: _reading, ...body } = node;
  switch (body.op) {
    case "scan":
      return { ...body, source: source(body.source) };
    case "survey_summarize":
      return {
        ...body,
        source: source(body.source),
        ...(body.where && { where: exprContent(body.where) }),
        ...(body.answer_derive && { answer_derive: each(body.answer_derive, derivedContent) }),
        measures: each(body.measures, measureContent),
      };
    case "attach_survival":
      return { ...body, input: input(body.input), source: source(body.source) };
    case "filter":
      return { ...body, input: input(body.input), predicate: exprContent(body.predicate) };
    case "select":
      return { ...body, input: input(body.input), columns: body.columns.map(untitled) };
    case "derive":
      return { ...body, input: input(body.input), columns: each(body.columns, derivedContent) };
    case "window":
      return { ...body, input: input(body.input), functions: each(body.functions, untitled) };
    case "aggregate":
      return { ...body, input: input(body.input), measures: each(body.measures, measureContent) };
    case "join":
      return { ...body, left: input(body.left), right: input(body.right) };
    case "union":
      return { ...body, inputs: body.inputs.map(input) };
    case "dedupe":
    case "sort_limit":
      return { ...body, input: input(body.input) };
    case "call":
      throw new Error("A call has no content of its own");
  }
}

/** Fingerprint of every node, inputs before the nodes that read them, as `linkCalls` orders them. */
export function digestNodes(
  linked: readonly Pick<LinkedNode, "node" | "alias_of" | "origin">[],
  catalog: Catalog,
  preserveLegacyPins = false,
): Map<string, Fp> {
  const sources = new Map<string, Fp>();
  const source = (id: string) => {
    const known = sources.get(id) ?? sourceFingerprint(catalog, id);
    sources.set(id, known);
    return known;
  };
  const out = new Map<string, Fp>();
  const input = (id: string) => out.get(id)!;
  for (const { node, alias_of, origin } of linked) {
    const step = preserveLegacyPins ? node : withLegacyUnit(node);
    if (alias_of) {
      out.set(node.id, input(alias_of));
      continue;
    }
    const content = nodeContent(step, input, source);
    const fixed = origin?.callee.fixed;
    if (fixed && (content.with_group_by || content.pass_group_by || content.on_group_by))
      content.fixed = [...fixed].sort();
    out.set(node.id, fingerprint(content));
  }
  return out;
}

/**
 * What a unit computes, and how it is called and what it answers with. Columns answer by name, so
 * the order they were written in is no part of either.
 */
export interface UnitIdentity {
  calculation: Fp;
  interface: Fp;
}

const parameters = (unit: Pick<AnalysisUnit, "params">) =>
  unordered(unit.params.map(({ name, type, default: value }) => ({ name, type, value })));

export function unitIdentity(g: DefinedGraph): UnitIdentity {
  const linked = g.nodes.map(({ linked: node, alias_of, origin }) => ({ node, alias_of, origin }));
  return {
    calculation: digestNodes(linked, g.catalog).get(g.unit.output)!,
    interface: fingerprint({
      params: parameters(g.unit),
      primary_measure: g.unit.primary_measure,
      columns: unordered(g.output_columns.map(({ key, scalar }) => [key, scalar])),
    }),
  };
}

/**
 * SHA-256 of a unit's identity, for a unit no one has checked. It leaves the output columns out:
 * they follow from the calculation and the parameters, so two digests agree exactly when two
 * identities do.
 */
export function logicDigest(unit: AnalysisUnit, registry: UnitResolver, catalog: Catalog): string {
  const diagnostics: KernelDiagnostic[] = [];
  const linked = linkCalls(unit, registry, diagnostics);
  if (!linked) throw new KernelError(diagnostics);
  return sha256(
    canonical({
      calculation: digestNodes(linked, catalog, true).get(unit.output),
      params: parameters(unit),
      primary_measure: primaryMeasureOf(unit, linked, unit.output),
    }),
  );
}
