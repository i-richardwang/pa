import { exprColumns, leafColumns, type Expr, type MeasureSpec } from "./ir.ts";
import { own } from "../protocol/types.ts";
import type { CohortRelation, ColumnType, KGuard } from "./types.ts";

export const SUPPRESSION_PREFIX = "__k_sup_";

export type GuardPredicate = { kind: "where"; expr: Expr } | { kind: "not_null"; column: string };

/** SQL of a `__k_sup_*` flag; TRUE means the guarded values are suppressed. */
export type SuppressionCondition =
  /** Entity or survey rows: distinct `support_key` count (filtered by `predicates`) is below `k`. */
  | { kind: "below_k"; k: number; support_key: string; predicates: GuardPredicate[] }
  /**
   * Cohort rows: a row the measure reads is itself suppressed, so its rollup would be partial.
   * `where` narrows the rows read; a predicate over suppressed columns narrows nothing.
   */
  | { kind: "inherited"; flags: string[]; where?: Expr }
  /** A regrouped key needs proven support on every contributing row, including unmatched joins. */
  | { kind: "group_key"; flags: string[] }
  /** Cohort rows: the group holds only rows that are suppressed as a whole. */
  | { kind: "all_hidden"; flags: string[] }
  | { kind: "any"; parts: SuppressionCondition[] };

export interface AggregateSuppression {
  flags: { name: string; condition: SuppressionCondition }[];
  /** Measure -> the flag masking it. */
  measures: Record<string, string>;
  /** Groups keyed by non-public values are dropped (HAVING) below this support, never masked. */
  min_support?: KGuard;
}

/** Per output column of a union: the unified flag and each branch's flags it ORs together. */
export interface UnionFlag {
  name: string;
  branches: string[][];
}

/**
 * The flag of one cohort window value: TRUE when any row the function read is suppressed, so no
 * value is computed over a hidden row or around one.
 */
export interface WindowFlag {
  name: string;
  /** Flags read off every row of the partition: where each row stands decides every row's value. */
  partition: string[];
  /** Flags read off the rows the value itself comes from: its frame, or the one row it copies. */
  frame: string[];
}

const union = <T>(...lists: T[][]): T[] => [...new Set(lists.flat())];

export function flagsOf(columns: Record<string, ColumnType>, names: Iterable<string>): string[] {
  return union(...[...names].map((n) => own(columns, n)?.suppression_flags ?? []));
}

export function countsKey(m: MeasureSpec, key: string): boolean {
  if (m.op !== "count" && m.op !== "count_distinct") return false;
  return !m.column || m.column === key;
}

function anyCondition(parts: SuppressionCondition[]): SuppressionCondition {
  const flat = parts.flatMap((p) => (p.kind === "any" ? p.parts : [p]));
  const unique = [...new Map(flat.map((p) => [JSON.stringify(p), p])).values()];
  return unique.length === 1 ? unique[0]! : { kind: "any", parts: unique };
}

export function belowK(guard: KGuard, predicates: GuardPredicate[]): SuppressionCondition {
  return { kind: "below_k", k: guard.k, support_key: guard.key, predicates };
}

/**
 * Support of one measure: distinct guarded entities among the rows the measure actually reads.
 * Survey answer counts keep respondents who answered the counted column (or the whole cell when
 * counting `*`/the key) as support, because their `where` only reads answers.
 */
export function measureGuard(
  m: MeasureSpec | undefined,
  guard: KGuard,
  deps: (column: string) => string[],
  answerCounts: boolean,
): SuppressionCondition {
  if (!m) return belowK(guard, []);
  if (m.op === "safe_ratio")
    return anyCondition([
      measureGuard(m.numerator, guard, deps, answerCounts),
      measureGuard(m.denominator, guard, deps, answerCounts),
    ]);
  if (countsKey(m, guard.key) && (answerCounts || !m.where)) return belowK(guard, []);
  if (answerCounts && m.op === "count" && m.column) {
    const nonNull = union([m.column], deps(m.column));
    return belowK(
      guard,
      nonNull.map((column) => ({ kind: "not_null" as const, column })),
    );
  }
  const cols = leafColumns(m);
  const nonNull = union(
    cols.filter((c) => c !== guard.key),
    ...cols.map(deps),
  );
  return belowK(guard, [
    ...(m.where ? [{ kind: "where" as const, expr: m.where }] : []),
    ...nonNull.map((column) => ({ kind: "not_null" as const, column })),
  ]);
}

/** Columns whose nullness gates a guard but are no longer addressable. */
export function missingGuardColumns(
  condition: SuppressionCondition,
  columns: Record<string, ColumnType>,
): string[] {
  const parts = condition.kind === "any" ? condition.parts : [condition];
  const preds = parts.flatMap((c) => (c.kind === "below_k" ? c.predicates : []));
  return union(
    preds.flatMap((p) => (p.kind === "not_null" && !own(columns, p.column) ? [p.column] : [])),
  );
}

/** What one measure over already-suppressed cohort rows inherits from the rows it reads. */
export function inheritedSuppression(
  input: CohortRelation,
  m: MeasureSpec | undefined,
): SuppressionCondition[] {
  if (!m) return [];
  if (m.op === "safe_ratio")
    return [m.numerator, m.denominator].flatMap((part) => inheritedSuppression(input, part));
  const read =
    m.op === "count" && !m.column
      ? input.row_suppression_flags
      : flagsOf(input.columns, leafColumns(m));
  const selecting = m.where ? flagsOf(input.columns, exprColumns(m.where)) : [];
  return [
    ...(selecting.length ? [{ kind: "inherited" as const, flags: selecting }] : []),
    ...(read.length
      ? [{ kind: "inherited" as const, flags: read, ...(m.where && { where: m.where }) }]
      : []),
  ];
}

/** Allocates deduplicated `__k_sup_<node>_*` flags; `row` is the whole-group condition, if any. */
export function suppressionPlanner(nodeId: string, row: SuppressionCondition | undefined) {
  const prefix = `${SUPPRESSION_PREFIX}${nodeId}_`;
  const rowFlag = `${prefix}row`;
  const flags: AggregateSuppression["flags"] = row ? [{ name: rowFlag, condition: row }] : [];
  const allocate = (parts: SuppressionCondition[]): string | undefined => {
    if (!parts.length) return undefined;
    const condition = anyCondition(parts);
    const key = JSON.stringify(condition);
    const found = flags.find((f) => JSON.stringify(f.condition) === key);
    if (found) return found.name;
    const name = `${prefix}${flags.length}`;
    flags.push({ name, condition });
    return name;
  };
  return { rowFlags: row ? [rowFlag] : [], flags, allocate };
}
