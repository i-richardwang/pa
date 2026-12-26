// Axiom 1: the fail-closed stock lattice. A stock is summable only with a positive proof; every
// operator that cannot carry the proof forward degrades it monotonically to `unsummable`.

import {
  type PhysicalScalarType,
  ARITHMETIC,
  exprChildren,
  exprColumns,
  valueBranches,
  type Expr,
  type JoinKeyPair,
} from "./ir.ts";
import { eventColumns } from "./temporal.ts";
import { own, type QuantityKind } from "../protocol/types.ts";
import {
  SINGLE_STOCK,
  UNSUMMABLE_STOCK,
  type ColumnType,
  type GrainRole,
  type StockProof,
} from "./types.ts";

/** Additivity of a value: its quantity kind and, for stocks, its additivity proof. */
export interface Additivity {
  quantity?: QuantityKind;
  stock?: StockProof;
}

type Columns = Record<string, ColumnType>;
type Lookup = (name: string) => ColumnType | undefined;
const MAX_UNIQUE_KEYS = 8;

/** Stock proofs of combined operands; a missing, unsummable or disagreeing proof fails closed. */
function mergeStocks(proofs: (StockProof | undefined)[]): StockProof {
  if (proofs.some((p) => !p || p.kind === "unsummable")) return UNSUMMABLE_STOCK;
  const periods = proofs.filter((p) => p?.kind === "per_period");
  const [first] = periods;
  if (!first) return SINGLE_STOCK;
  const same = periods.every((p) => p.period === first.period && p.unit === first.unit);
  return same ? first : UNSUMMABLE_STOCK;
}

/** Division by a constant preserves additivity. A column in the denominator creates a rate. */
const isRatio = (e: Expr) =>
  e.kind === "binary" && (e.op === "/" || e.op === "safe_div") && exprColumns(e.right).length > 0;

/** Quantity carried by an expression's value: rate dominates stock (forbids both SUM and AVG). */
export function inferQuantity(e: Expr, column: Lookup): Additivity {
  if (e.kind === "col") {
    const c = column(e.name);
    return { quantity: c?.quantity, ...(c?.quantity === "stock" && { stock: c.stock }) };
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
  if (inferred.some((q) => q.quantity === "ordinal")) return { quantity: "ordinal" };
  const stocks = inferred.filter((q) => q.quantity === "stock");
  if (stocks.length) return { quantity: "stock", stock: mergeStocks(stocks.map((q) => q.stock)) };
  return {};
}

/**
 * Monotone relabeling: an explicit `quantity` may tighten (`* -> rate`, `untyped -> stock`), but
 * never downgrade a stock or rate to a summable quantity (`undefined` marks the violation).
 */
export function settleQuantity(
  inferred: Additivity,
  explicit: QuantityKind | undefined,
): Additivity | undefined {
  if (!explicit) return inferred;
  if (explicit === "rate") return { quantity: "rate" };
  const guarded =
    inferred.quantity === "stock" ||
    inferred.quantity === "rate" ||
    inferred.quantity === "ordinal";
  if (guarded && explicit !== inferred.quantity) return undefined;
  return explicit === "stock"
    ? { quantity: "stock", stock: inferred.stock }
    : { quantity: explicit };
}

/** Column fields of an additivity; a stock without a proof is `unsummable`. */
export function additivity(a: Additivity): Pick<ColumnType, "quantity" | "stock"> {
  return {
    ...(a.quantity && { quantity: a.quantity }),
    ...(a.quantity === "stock" && { stock: a.stock ?? UNSUMMABLE_STOCK }),
  };
}

/** Compositional nullability of an expression's value. */
export function exprNullable(e: Expr, column: Lookup): boolean {
  const nullable = (x: Expr) => exprNullable(x, column);
  switch (e.kind) {
    case "col":
      return column(e.name)?.nullable ?? true;
    case "lit":
      return e.value === null;
    case "param":
      return false;
    case "coalesce":
      return e.args.every(nullable);
    case "case_when":
      return e.branches.some((b) => nullable(b.result)) || (e.else ? nullable(e.else) : true);
    case "unary":
      return e.op === "not" && nullable(e.arg);
    case "time_eval":
      return eventColumns(e.time).some((c) => column(c)?.nullable ?? true);
    case "binary":
      // Division by zero yields NULL.
      return e.op === "/" || e.op === "safe_div" || exprChildren(e).some(nullable);
    default:
      return exprChildren(e).some(nullable);
  }
}

const hasRole = (col: ColumnType | undefined, kind: GrainRole["kind"], id: string) =>
  !!col && !col.nullable && col.grain_role?.kind === kind && col.grain_role.id === id;

/** Copies and renames retain their period identity. One such key suffices. */
export const nonNullPeriod = (cols: string[], period: string, columns: Columns) =>
  cols.find((c) => hasRole(own(columns, c), "period", period));

export const hasNonNullPeriod = (cols: string[], period: string, columns: Columns) =>
  nonNullPeriod(cols, period, columns) !== undefined;

/** `cols` is a non-empty set of non-null unit keys of namespace `unit`. */
const isUnitPartition = (cols: string[], unit: string, columns: Columns) =>
  cols.length > 0 && cols.every((c) => hasRole(own(columns, c), "unit", unit));

/** `dedupe(partition)` collapses `per_period` to `single` only by its own unit keys, period free. */
export function dedupedStock(stock: StockProof | undefined, by: string[], columns: Columns) {
  if (stock?.kind !== "per_period" || !stock.unit) return stock;
  if (hasNonNullPeriod(by, stock.period, columns)) return stock;
  return isUnitPartition(by, stock.unit, columns) ? SINGLE_STOCK : stock;
}

/** A `per_period` stock keeps its proof only while a non-null column of its period survives. */
export function survivingStock(stock: StockProof | undefined, columns: Columns) {
  if (stock?.kind !== "per_period") return stock;
  return hasNonNullPeriod(Object.keys(columns), stock.period, columns) ? stock : UNSUMMABLE_STOCK;
}

/** Deduplicated minimal unique keys, capped so fan-out products stay bounded. */
export function uniqueKeys(keys: string[][]): string[][] {
  const seen = new Map(keys.map((k) => [...new Set(k)].sort()).map((k) => [k.join("\0"), k]));
  const minimal: string[][] = [];
  for (const key of [...seen.values()].sort((a, b) => {
    if (a.length !== b.length) return a.length - b.length;
    const sa = a.join("\0");
    const sb = b.join("\0");
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  })) {
    const set = new Set(key);
    if (minimal.some((m) => m.every((c) => set.has(c)))) continue;
    minimal.push(key);
    if (minimal.length >= MAX_UNIQUE_KEYS) break;
  }
  return minimal;
}

/** Keys whose every column survives a projection, renamed. */
export function remapKeys(keys: string[][], to: (name: string) => string | undefined): string[][] {
  const mapped = keys.map((k) => k.map(to));
  return uniqueKeys(mapped.filter((k): k is string[] => k.every((c) => c !== undefined)));
}

interface Grained {
  columns: Columns;
  unique_keys: string[][];
  withheld_non_null?: string[];
}

const EXACT_PHYSICAL = new Set<PhysicalScalarType>([
  "utf8",
  "boolean",
  "date",
  "timestamp",
  "timestamptz",
  "int32",
  "int64",
]);
const EXACT_INT = new Set<PhysicalScalarType>(["int32", "int64"]);

/**
 * SQL equality on the pair is lossless and injective: identical exact storage types or two integer
 * widths. Floats, decimals, unknown numeric widths and DATE/TIMESTAMP mixes may coerce lossily.
 */
export function exactPair(l: ColumnType | undefined, r: ColumnType | undefined): boolean {
  const [lp, rp] = [l?.physical_type, r?.physical_type];
  if (!lp || !rp || !EXACT_PHYSICAL.has(lp) || !EXACT_PHYSICAL.has(rp)) return false;
  return lp === rp || (EXACT_INT.has(lp) && EXACT_INT.has(rp));
}

/** Whether a side has at most one row per join key; only exact key pairs prove it. */
export function uniqueSides(L: Grained, R: Grained, on: JoinKeyPair[]) {
  const exact = on.filter((p) => exactPair(own(L.columns, p.left), own(R.columns, p.right)));
  const covers = (rel: Grained, side: "left" | "right") =>
    rel.unique_keys.some((key) => key.every((c) => exact.some((p) => p[side] === c)));
  return { left: covers(L, "left"), right: covers(R, "right") };
}

/**
 * Grain of an equi-join. A side keeps its stocks only when the other side is unique on the join
 * keys. Right grain roles take a fresh `@r:<joinId>` namespace (a period may instead be equated in
 * `on` to a non-null left period); an outer join drops right roles and any right unit proof.
 */
export function joinGrain(
  L: Grained,
  R: Grained,
  on: JoinKeyPair[],
  inner: boolean,
  columns: Columns,
  right: { from: string; to: string }[],
  withheldRight: { from: string; to: string }[],
  joinId: string,
): string[][] {
  const { left: leftUnique, right: rightUnique } = uniqueSides(L, R, on);
  const fresh = (id: string) => `${id}@r:${joinId}`;
  const periodEquiv = new Map<string, string>();
  const equatedPeriod = new Map<string, GrainRole>();
  for (const p of on) {
    const [l, r] = [own(L.columns, p.left), own(R.columns, p.right)];
    if (l?.grain_role?.kind !== "period" || r?.grain_role?.kind !== "period") continue;
    if (l.nullable || r.nullable || !exactPair(l, r)) continue;
    periodEquiv.set(r.grain_role.id, l.grain_role.id);
    equatedPeriod.set(p.right, l.grain_role);
  }
  const subjectOn = (from: string, entity: string) =>
    on.some((p) => {
      const l = own(L.columns, p.left);
      return (
        p.right === from &&
        exactPair(l, own(R.columns, p.right)) &&
        !l?.nullable &&
        !!l?.identity?.subject &&
        l.identity.entity === entity
      );
    });
  if (!rightUnique)
    for (const [name, col] of Object.entries(L.columns))
      if (col.quantity === "stock") columns[name] = { ...col, stock: UNSUMMABLE_STOCK };
  for (const { from, to } of right) {
    const col = columns[to]!;
    const role = col.grain_role;
    const matched = inner && leftUnique && rightUnique;
    if (col.identity?.subject && !(matched && subjectOn(from, col.identity.entity)))
      col.identity = { ...col.identity, subject: false };
    if (!inner) {
      col.nullable = true;
      delete col.grain_role;
    } else if (role) col.grain_role = equatedPeriod.get(from) ?? { ...role, id: fresh(role.id) };
  }
  for (const { from, to } of right) {
    const col = columns[to]!;
    const raw = own(R.columns, from)?.stock ?? UNSUMMABLE_STOCK;
    if (col.quantity !== "stock") continue;
    if (!leftUnique || raw.kind !== "per_period") {
      col.stock = leftUnique ? raw : UNSUMMABLE_STOCK;
      continue;
    }
    const period = inner
      ? (periodEquiv.get(raw.period) ?? fresh(raw.period))
      : periodEquiv.get(raw.period);
    const unit = inner && raw.unit ? fresh(raw.unit) : undefined;
    col.stock =
      period && hasNonNullPeriod(Object.keys(columns), period, columns)
        ? { kind: "per_period", period, ...(unit && { unit }) }
        : UNSUMMABLE_STOCK;
  }
  const exact = on.filter((p) => exactPair(own(L.columns, p.left), own(R.columns, p.right)));
  // Only right columns actually projected to the output (plus non-colliding withheld columns for
  // viewer-independent key tracking) may carry right uniqueness; collapsed non-exact keys never do.
  const keptRight = new Map(right.map((r) => [r.from, r.to]));
  for (const { from, to } of withheldRight) if (!keptRight.has(from)) keptRight.set(from, to);
  const rightOutNames = new Set(keptRight.values());
  const rightNonNull = (col: string) =>
    own(R.columns, col)
      ? own(R.columns, col)!.nullable === false
      : !!R.withheld_non_null?.includes(col);
  // Under a left join, non-equated right key columns must be non-null in R so unmatched NULL rows
  // (at most one per left key) cannot collide with matched rows.
  const mapRightKey = (r: string[], leftSet?: ReadonlySet<string>): string[] | undefined => {
    const out: string[] = [];
    for (const col of r) {
      const pair =
        (leftSet && exact.find((p) => p.right === col && leftSet.has(p.left))) ??
        exact.find((p) => p.right === col);
      if (pair) {
        out.push(pair.left);
        continue;
      }
      if (!inner && !rightNonNull(col)) return undefined;
      const to = keptRight.get(col);
      if (!to) return undefined;
      out.push(to);
    }
    return out;
  };
  const leftKeys = L.unique_keys.filter((l) => l.every((c) => !rightOutNames.has(c)));
  const keys = [...(rightUnique ? leftKeys : [])];
  if (leftUnique && inner) {
    for (const r of R.unique_keys) {
      const kept = r.map((c) => keptRight.get(c));
      if (kept.every((c): c is string => c !== undefined)) keys.push(kept);
      const mapped = mapRightKey(r);
      if (mapped) keys.push(mapped);
    }
  }
  if (!keys.length) {
    for (const l of leftKeys) {
      const leftSet = new Set(l);
      for (const r of R.unique_keys) {
        const mapped = mapRightKey(r, leftSet);
        if (mapped) keys.push([...l, ...mapped]);
      }
    }
  }
  return uniqueKeys(keys);
}

/**
 * Proof of a stock measure grouped by `groupBy`. Summarizing a stock keeps `per_period` when
 * grouped by its period, collapses to `single` when grouped by exactly its unit keys, and otherwise
 * fails closed. Explicitly tagging a non-stock measure (e.g. `count_distinct`) as `stock` has no
 * disjoint-partition proof and fails closed to `unsummable`.
 */
export function measureStock(source: ColumnType | undefined, groupBy: string[], rel: Grained) {
  if (source?.quantity !== "stock") return UNSUMMABLE_STOCK;
  const own = source.stock ?? UNSUMMABLE_STOCK;
  if (own.kind !== "per_period" || hasNonNullPeriod(groupBy, own.period, rel.columns)) return own;
  const collapsed = own.unit && isUnitPartition(groupBy, own.unit, rel.columns);
  return collapsed ? SINGLE_STOCK : UNSUMMABLE_STOCK;
}

/** Unmatched rows may come from either side, so neither input's proof alone suffices. */
export function fullJoinGrain(
  L: Grained,
  R: Grained,
  on: JoinKeyPair[],
  columns: Columns,
): string[][] {
  const left = on.map((p) => p.left);
  const right = on.map((p) => p.right);
  const covers = (rel: Grained, names: string[]) =>
    rel.unique_keys.some((k) => k.every((name) => names.includes(name)));
  const proven =
    covers(L, left) &&
    covers(R, right) &&
    on.every((p) => exactPair(own(L.columns, p.left), own(R.columns, p.right)));
  for (const col of Object.values(columns)) {
    if (col.quantity === "stock")
      col.stock = proven ? survivingStock(col.stock, columns) : UNSUMMABLE_STOCK;
  }
  return proven ? [left] : [];
}
