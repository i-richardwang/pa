import { exprColumns, leafColumns, type Expr, type MeasureSpec } from "./ir.ts";
import { own } from "../protocol/types.ts";
import type { CohortRelation, ColumnType, KGuard } from "./types.ts";

export const SUPPRESSION_PREFIX = "__k_sup_";

export type GuardPredicate = { kind: "where"; expr: Expr } | { kind: "not_null"; column: string };

/** SQL of a `__k_sup_*` flag; TRUE means the guarded values are suppressed. */
export type SuppressionCondition =
  /** Entity or survey rows: distinct `support_key` count (filtered by `predicates`) is below `k`. */
  | { kind: "below_k"; k: number; support_key: string; predicates: GuardPredicate[] }
  /** Cohort rows: suppressed rows were present and no unsuppressed value remained. */
  | { kind: "residual"; flags: string[]; column?: string }
  | { kind: "any"; parts: SuppressionCondition[] };

export interface AggregateSuppression {
  flags: { name: string; condition: SuppressionCondition }[];
  /** Measure -> its masking flag and the input flags whose rows it never reads. */
  measures: Record<string, { flag?: string; exclude: string[] }>;
  /** Groups keyed by non-public values are dropped (HAVING) below this support, never masked. */
  min_support?: KGuard;
}

/** Per output column of a union: the unified flag and each branch's flags it ORs together. */
export interface UnionFlag {
  name: string;
  branches: string[][];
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

function belowK(guard: KGuard, predicates: GuardPredicate[]): SuppressionCondition {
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

/** Masking of one measure over already-flagged cohort rows: flags it skips and its residual. */
export function cohortMasking(
  input: CohortRelation,
  m: MeasureSpec | undefined,
): { exclude: string[]; condition?: SuppressionCondition; wholeRow: boolean } {
  if (!m) return { exclude: [], wholeRow: false };
  if (m.op === "safe_ratio") {
    const parts = [cohortMasking(input, m.numerator), cohortMasking(input, m.denominator)];
    const conds = parts.flatMap((p) => (p.condition ? [p.condition] : []));
    return {
      exclude: union(...parts.map((p) => p.exclude)),
      ...(conds.length && { condition: anyCondition(conds) }),
      wholeRow: parts.every((p) => p.wholeRow),
    };
  }
  const whereRefs = m.where ? exprColumns(m.where) : [];
  const refs = [...leafColumns(m), ...whereRefs];
  const read = flagsOf(input.columns, refs);
  const rowCount = m.op === "count" && !m.column;
  const exclude = read.length ? read : rowCount ? input.row_suppression_flags : [];
  if (!exclude.length) return { exclude, wholeRow: false };
  return {
    exclude,
    condition: { kind: "residual", flags: exclude, ...(m.column && { column: m.column }) },
    wholeRow: rowCount && !flagsOf(input.columns, whereRefs).length,
  };
}

/** Allocates deduplicated `__k_sup_<node>_*` flags; a guarded grouping always gets its row flag. */
export function suppressionPlanner(nodeId: string, guard: KGuard | undefined) {
  const prefix = `${SUPPRESSION_PREFIX}${nodeId}_`;
  const rowFlag = `${prefix}row`;
  const flags: AggregateSuppression["flags"] = guard
    ? [{ name: rowFlag, condition: belowK(guard, []) }]
    : [];
  const measures: AggregateSuppression["measures"] = {};
  const allocate = (parts: SuppressionCondition[], wholeRow: boolean): string | undefined => {
    if (!parts.length) return undefined;
    const condition = anyCondition(parts);
    const key = JSON.stringify(condition);
    const found = flags.find((f) => JSON.stringify(f.condition) === key);
    if (found) return found.name;
    const name = wholeRow ? rowFlag : `${prefix}${flags.length}`;
    flags.push({ name, condition });
    return name;
  };
  return { rowFlag, flags, measures, allocate };
}
