import { ARITHMETIC, exprColumns, valueBranches, type Expr, type JoinKeyPair } from "./ir.ts";
import {
  DUPLICATED_PERIOD,
  type ColumnType,
  type QuantityKind,
  type RelationType,
} from "./types.ts";

/** Additivity of a value: its quantity kind and, for stocks, the period a sum must group by. */
export interface Additivity {
  quantity?: QuantityKind;
  stock_period?: string;
}

const MAX_UNIQUE_KEYS = 8;

/** Stock periods of operands combined into one value; disagreeing periods cannot be summed. */
function mergePeriods(periods: (string | undefined)[]): string | undefined {
  if (periods.includes(DUPLICATED_PERIOD)) return DUPLICATED_PERIOD;
  const defined = [...new Set(periods.filter((p): p is string => p !== undefined))];
  return defined.length > 1 ? DUPLICATED_PERIOD : defined[0];
}

/** A true ratio divides by a column/measure; dividing by a constant scales without changing unit. */
const isRatio = (e: Expr) =>
  e.kind === "binary" && (e.op === "/" || e.op === "safe_div") && exprColumns(e.right).length > 0;

/** Quantity carried by an expression's value: rate dominates stock (forbids both SUM and AVG). */
export function inferQuantity(
  e: Expr,
  column: (name: string) => ColumnType | undefined,
): Additivity {
  if (e.kind === "col") {
    const c = column(e.name);
    return { quantity: c?.quantity, stock_period: c?.stock_period };
  }
  if (isRatio(e)) return { quantity: "rate" };
  const parts =
    e.kind === "binary" && ARITHMETIC.has(e.op)
      ? [e.left, e.right]
      : e.kind === "case_when" || e.kind === "coalesce"
        ? valueBranches(e)
        : [];
  const inferred = parts.map((p) => inferQuantity(p, column));
  if (inferred.some((q) => q.quantity === "rate")) return { quantity: "rate" };
  const stocks = inferred.filter((q) => q.quantity === "stock");
  if (stocks.length)
    return { quantity: "stock", stock_period: mergePeriods(stocks.map((q) => q.stock_period)) };
  return {};
}

/**
 * Pure monotone additivity lattice: an explicit `quantity` may tighten (`* -> rate` or
 * `untyped -> stock`), but can never downgrade a `stock` or `rate` to a summable quantity.
 */
export function settleQuantity(
  inferred: Additivity,
  explicit: QuantityKind | undefined,
): Additivity | undefined {
  if (!explicit) return inferred;
  if (explicit === "rate") return { quantity: "rate" };
  const guarded = inferred.quantity === "stock" || inferred.quantity === "rate";
  if (guarded && explicit !== inferred.quantity) return undefined;
  return explicit === "stock" && inferred.quantity === "stock" ? inferred : { quantity: explicit };
}

/** True when `cols` includes any column carrying the canonical `periodKey` (including copies/renames). */
export function hasPeriod(
  cols: string[],
  periodKey: string,
  columns: Record<string, ColumnType>,
): boolean {
  return cols.some((c) => columns[c]?.period_key === periodKey);
}

export function additivity(a: Additivity): Pick<ColumnType, "quantity" | "stock_period"> {
  return {
    ...(a.quantity && { quantity: a.quantity }),
    ...(a.quantity === "stock" && a.stock_period !== undefined && { stock_period: a.stock_period }),
  };
}

/** Deduplicated unique keys, capped so fan-out products stay bounded. */
export function uniqueKeys(keys: string[][]): string[][] {
  const seen = new Map<string, string[]>();
  for (const k of keys) {
    const key = [...new Set(k)].sort();
    seen.set(JSON.stringify(key), key);
  }
  return [...seen.values()].slice(0, MAX_UNIQUE_KEYS);
}

/** Keys whose every column survives a projection, renamed. */
export function remapKeys(keys: string[][], to: (name: string) => string | undefined): string[][] {
  return uniqueKeys(
    keys.flatMap((k) => {
      const mapped = k.map(to);
      return mapped.every((c): c is string => c !== undefined) ? [mapped] : [];
    }),
  );
}

interface Grained {
  columns: Record<string, ColumnType>;
  unique_keys: string[][];
}

/**
 * Grain of an equi-join result. A side keyed by a unique key of the other side cannot fan it out;
 * otherwise that side's stock columns repeat and become unsummable. Mutates the merged `columns`
 * (right entries are fresh copies; left entries are replaced, never edited in place).
 */
export function joinGrain(
  L: Grained,
  R: Grained,
  on: JoinKeyPair[],
  inner: boolean,
  columns: Record<string, ColumnType>,
  right: { from: string; to: string }[],
  renamed: (name: string) => string | undefined,
  joinId: string,
): string[][] {
  const covered = (keys: string[][], side: "left" | "right") =>
    keys.some((k) => k.every((c) => on.some((p) => p[side] === c)));
  const rightUnique = covered(R.unique_keys, "right");
  const leftUnique = covered(L.unique_keys, "left");
  const matchedSubject = (from: string, entity: string) =>
    inner &&
    rightUnique &&
    leftUnique &&
    on.some((p) => {
      if (p.right !== from) return false;
      const l = L.columns[p.left]?.identity;
      return !!l?.subject && l.entity === entity;
    });
  const periodAlias = new Map<string, string>();
  for (const p of on) {
    const lp = L.columns[p.left]?.period_key;
    const rp = R.columns[p.right]?.period_key;
    if (lp && rp) periodAlias.set(rp, lp);
  }
  const leftPeriods = new Set(
    Object.values(L.columns).flatMap((c) => [
      ...(c.period_key ? [c.period_key] : []),
      ...(c.stock_period && c.stock_period !== DUPLICATED_PERIOD ? [c.stock_period] : []),
      ...(c.org_grain_period ? [c.org_grain_period] : []),
    ]),
  );
  if (!rightUnique)
    for (const [name, col] of Object.entries(L.columns))
      if (col.quantity === "stock") columns[name] = { ...col, stock_period: DUPLICATED_PERIOD };
  for (const { to } of right) {
    const col = columns[to]!;
    if (!col.period_key) continue;
    if (inner) {
      if (periodAlias.has(col.period_key)) col.period_key = periodAlias.get(col.period_key)!;
    } else {
      // On an outer join every right column may be NULL-padded; give it a fresh nullable period
      // identity so it can never satisfy a left stock's period, even when both sides share a scan.
      col.period_key = `${col.period_key}@outer:${joinId}`;
    }
  }
  const survivingPeriods = new Set(
    Object.values(columns).flatMap((c) => (c.period_key ? [c.period_key] : [])),
  );
  for (const { from, to } of right) {
    const col = columns[to]!;
    if (col.identity?.subject && !matchedSubject(from, col.identity.entity))
      col.identity = { ...col.identity, subject: false };
    if (col.org_grain_period) {
      if (!inner) {
        delete col.org_grain_period;
      } else {
        const target = periodAlias.get(col.org_grain_period) ?? col.org_grain_period;
        if (leftPeriods.has(target)) {
          if (on.some((p) => p.right === from && L.columns[p.left]?.org_grain_period === target))
            col.org_grain_period = target;
          else delete col.org_grain_period;
        } else if (!leftUnique) {
          delete col.org_grain_period;
        }
      }
    }
    if (col.quantity !== "stock") continue;
    const rawPeriod = R.columns[from]?.stock_period;
    const period =
      rawPeriod === undefined || rawPeriod === DUPLICATED_PERIOD
        ? rawPeriod
        : periodAlias.has(rawPeriod)
          ? periodAlias.get(rawPeriod)!
          : inner
            ? rawPeriod
            : `${rawPeriod}@outer:${joinId}`;
    col.stock_period = !leftUnique
      ? DUPLICATED_PERIOD
      : period === undefined || period === DUPLICATED_PERIOD
        ? period
        : survivingPeriods.has(period)
          ? period
          : DUPLICATED_PERIOD;
    if (col.stock_period === undefined) delete col.stock_period;
  }
  const rightKeys = remapKeys(R.unique_keys, renamed);
  const keys = [...(rightUnique ? L.unique_keys : []), ...(leftUnique && inner ? rightKeys : [])];
  if (!keys.length)
    for (const l of L.unique_keys) for (const r of rightKeys) keys.push([...l, ...r]);
  return uniqueKeys(keys);
}

const temporal = (c: ColumnType | undefined) => c?.scalar === "date" || c?.scalar === "timestamp";

/**
 * Stock period of a partition-level window value copied onto every row of its partition: the
 * source period when partitions are single rows, else the one date column of a unique key the
 * partition leaves free; unsummable otherwise.
 */
export function replicatedPeriod(
  source: string | undefined,
  partition: string[],
  rel: Grained,
): string | undefined {
  for (const k of rel.unique_keys) {
    const free = k.filter((c) => !partition.includes(c));
    if (free.length === 0) return source;
    const freeCol = rel.columns[free[0]!];
    if (
      free.length === 1 &&
      source !== DUPLICATED_PERIOD &&
      temporal(freeCol) &&
      freeCol?.period_key
    )
      return freeCol.period_key;
  }
  return DUPLICATED_PERIOD;
}

/**
 * After `dedupe(partition)`, a stock period no longer repeats a unit's stock only when `partition`
 * is strictly keyed by that unit's own non-null subject identity (entity layer) or non-null
 * org-scope grain columns of that same period (cohort `org_aggregate` layer) — never by nullable
 * outer-join right columns or mutable `org_attribution` targets.
 */
export function dedupedPeriod(
  period: string | undefined,
  partition: string[],
  rel: RelationType,
): string | undefined {
  if (
    period === undefined ||
    period === DUPLICATED_PERIOD ||
    hasPeriod(partition, period, rel.columns) ||
    partition.length === 0
  )
    return period;
  if (rel.layer === "entity") {
    const entities = new Set(partition.map((c) => rel.columns[c]?.identity?.entity));
    const subjects =
      entities.size === 1 && partition.every((c) => rel.columns[c]?.identity?.subject);
    return subjects ? undefined : period;
  }
  const orgGrain = partition.every((c) => rel.columns[c]?.org_grain_period === period);
  return orgGrain ? undefined : period;
}

/**
 * Period of a stock measure grouped by `groupBy`: the source column's period when grouped by any
 * column with that `period_key`, else a grouped date column that is part of the input's grain.
 */
export function measurePeriod(
  source: ColumnType | undefined,
  groupBy: string[],
  rel: Grained,
): string | undefined {
  const own = source?.stock_period;
  if (own && own !== DUPLICATED_PERIOD && hasPeriod(groupBy, own, rel.columns)) return own;
  const periods = new Set(
    Object.values(rel.columns).flatMap((c) =>
      c.stock_period && c.stock_period !== DUPLICATED_PERIOD ? [c.stock_period] : [],
    ),
  );
  const hit = groupBy.find((g) => {
    const pk = rel.columns[g]?.period_key;
    if (!pk) return false;
    return (
      periods.has(pk) ||
      (temporal(rel.columns[g]) &&
        rel.unique_keys.some((k) => k.length > 1 && hasPeriod(k, pk, rel.columns)))
    );
  });
  return hit ? rel.columns[hit]?.period_key : undefined;
}
