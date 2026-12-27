import { randomBytes, randomUUID } from "node:crypto";
import type { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import type { Catalog, Publication, SourceSpec } from "./catalog.ts";
import { compileGraph, tableSql, type CompiledPlan, type CompiledStatement } from "./compiler.ts";
import {
  PHYSICAL_SCALAR,
  type PhysicalScalarType,
  exprColumns,
  type AnalysisUnit,
  type Expr,
  type RegressionAssertion,
  type UnitInvariant,
  type UnitResolver,
} from "./ir.ts";
import { buildDefinition } from "./definition.ts";
import { buildRunFacts, type ExecutionFacts } from "./run_facts.ts";
import type { Definition, RunFacts } from "../protocol/reading.ts";
import type { GovernancePolicy } from "./policy_validate.ts";
import { periodStart, elapsedUnits } from "./temporal.ts";
import type { ClockSpec } from "../protocol/clock.ts";
import { typeCheck } from "./type_checker.ts";
import type { CheckedGraph } from "./check_context.ts";
import {
  diagnostic,
  KernelError,
  own,
  type KernelDiagnostic,
  type KernelRow,
  type OutputColumn,
  type Scalar,
  type ScalarType,
} from "../protocol/types.ts";
import type { AuditRecord, CensoredCount, ExecutionTrace, ViewerContext } from "./types.ts";

type ResultRow = Record<string, Scalar>;

export interface ExecuteInput {
  signal?: AbortSignal;
  max_rows?: number;
  instance: DuckDBInstance;
  unit: AnalysisUnit;
  catalog: Catalog;
  /** Live governance the catalog is read under (defaults to the catalog's inline policy). */
  policy?: GovernancePolicy;
  registry: UnitResolver;
  viewer: ViewerContext;
  clock: ClockSpec;
  manifest: Publication;
  group_by?: string[];
  params?: Record<string, unknown>;
  /** Forwarded to the type checker; services that persist or return results set it. */
  require_aggregated?: boolean;
  /** The definition of the view `unit` was composed from, whose uses bind their own parameters. */
  reading?: Definition;
  /** The view's own filters, already part of `unit`. */
  view_filters?: RunFacts["view_filters"];
  /** Invoked once right before DuckDB reads rows from the verified sources. */
  onDataRead?: (sources: readonly string[]) => void;
}

export interface ExecutionResult {
  columns: OutputColumn[];
  rows: KernelRow[];
  meta: ExecutionTrace;
  audit: AuditRecord;
  reading: Definition;
  run_facts: ExecutionFacts;
  checked: CheckedGraph;
  /** Main SQL statement; the session salt is a bound parameter and never appears in it. */
  sql: string;
}

type ExecuteResult =
  | { ok: true; result: ExecutionResult }
  | { ok: false; diagnostics: KernelDiagnostic[] };

const DUCKDB_TYPES = new Map<string, PhysicalScalarType>([
  ...(["VARCHAR", "TEXT", "STRING"] as const).map((t) => [t, "utf8"] as const),
  ...(["BOOLEAN", "BOOL"] as const).map((t) => [t, "boolean"] as const),
  ["DATE", "date"],
  ...["TINYINT", "SMALLINT", "INTEGER", "INT", "INT1", "INT2", "INT4"].map(
    (t) => [t, "int32"] as const,
  ),
  ...["BIGINT", "INT8", "UTINYINT", "USMALLINT", "UINTEGER"].map((t) => [t, "int64"] as const),
  ...["FLOAT", "FLOAT4", "REAL"].map((t) => [t, "float32"] as const),
  ...["DOUBLE", "FLOAT8"].map((t) => [t, "float64"] as const),
]);

/** Storage type of a DuckDB column type; `undefined` for types the kernel cannot model exactly. */
export function mapDuckDbType(raw: string): PhysicalScalarType | undefined {
  const type = raw.trim().toUpperCase();
  if (type === "TIMESTAMPTZ" || type === "TIMESTAMP WITH TIME ZONE") return "timestamptz";
  if (type === "TIMESTAMP" || /^TIMESTAMP_(S|MS|US|NS)$/.test(type)) return "timestamp";
  if (/^(DECIMAL|NUMERIC)\b/.test(type)) return "decimal";
  return DUCKDB_TYPES.get(type);
}

/**
 * Top-level column names declared inside a Parquet file's raw schema, grouped case-insensitively.
 * DuckDB's `read_parquet` renames colliding columns (`k` + `K` -> `k`, `K_1`) before `DESCRIBE`
 * sees them, so inspecting `parquet_schema` directly exposes every raw collision.
 */
async function parquetTopLevelColumns(
  conn: DuckDBConnection,
  path: string,
): Promise<Map<string, string[]>> {
  const reader = await conn.runAndReadAll(
    "SELECT file_name, name, num_children FROM parquet_schema($1)",
    [path],
  );
  const byFile = new Map<string, { name: string; num_children: unknown }[]>();
  for (const r of reader.getRowObjectsJson()) {
    const file = String(r.file_name);
    byFile.set(file, [
      ...(byFile.get(file) ?? []),
      { name: String(r.name), num_children: r.num_children },
    ]);
  }
  const out = new Map<string, string[]>();
  for (const rows of byFile.values()) {
    let i = 1;
    const skip = (n: number) => {
      for (let k = 0; k < n && i < rows.length; k++) {
        const children = Number(rows[i++]!.num_children ?? 0);
        if (children > 0) skip(children);
      }
    };
    const seen = new Map<string, string[]>();
    const rootChildren = Number(rows[0]?.num_children ?? 0);
    for (let k = 0; k < rootChildren && i < rows.length; k++) {
      const row = rows[i++]!;
      const key = row.name.toLowerCase();
      seen.set(key, [...(seen.get(key) ?? []), row.name]);
      const children = Number(row.num_children ?? 0);
      if (children > 0) skip(children);
    }
    for (const [key, names] of seen) {
      const prev = out.get(key);
      if (!prev || names.length > 1) out.set(key, names);
      else if (prev.length === 1 && prev[0] !== names[0]) out.set(key, [...prev, ...names]);
    }
  }
  return out;
}

/** Live DuckDB column types grouped by lowercased identifier (DuckDB matches columns case-insensitively). */
export async function inspectPhysicalColumns(
  conn: DuckDBConnection,
  tableRef: string,
): Promise<Map<string, { name: string; type: string }[]>> {
  const params: string[] = [];
  const table = tableSql(tableRef, (path) => `$${params.push(path)}`);
  const reader = await conn.runAndReadAll(`DESCRIBE SELECT * FROM ${table} LIMIT 0`, params);
  const rows = reader.getRowObjectsJson();
  const out = new Map<string, { name: string; type: string }[]>();
  for (const r of rows) {
    const name = String(r.column_name);
    const key = name.toLowerCase();
    out.set(key, [...(out.get(key) ?? []), { name, type: String(r.column_type) }]);
  }
  if (tableRef.endsWith(".parquet")) {
    const raw = await parquetTopLevelColumns(conn, tableRef);
    // Drop DuckDB-synthesized rename aliases (e.g. `K_1`) absent from the raw Parquet schema.
    for (const key of [...out.keys()]) if (!raw.has(key)) out.delete(key);
    for (const [key, names] of raw)
      if (names.length > 1)
        out.set(
          key,
          names.map((name) => ({ name, type: "DUPLICATE" })),
        );
  }
  return out;
}

/**
 * Declared columns whose live storage type is missing, case-ambiguous or contradicts their
 * declared scalar or storage type, plus any case-colliding columns in the underlying table.
 */
function physicalMismatches(
  source: SourceSpec,
  actual: Map<string, { name: string; type: string }[]>,
): KernelDiagnostic[] {
  const ambiguous = [...actual.values()]
    .filter((hits) => hits.length > 1)
    .map((hits) =>
      diagnostic(
        "CATALOG_INVALID",
        "",
        `数据源「${source.id}」在实际数据表中存在大小写不敏感的重名列（${hits.map((h) => h.name).join("、")}）`,
        "清理数据表中仅大小写不同的重名列",
      ),
    );
  const declared = Object.entries(source.columns).flatMap(([name, c]) => {
    const hits = actual.get(name.toLowerCase()) ?? [];
    if (!hits.length)
      return [
        diagnostic(
          "CATALOG_INVALID",
          "",
          `数据源「${source.id}」的声明列「${name}」在实际数据表中不存在`,
          "移除目录中多余列或补齐实际数据表的对应列",
        ),
      ];
    if (hits.length > 1) return [];
    const raw = hits[0]!.type;
    const physical = mapDuckDbType(raw);
    const label = c.physical_type ?? c.scalar;
    if (
      physical &&
      PHYSICAL_SCALAR[physical] === c.scalar &&
      (c.physical_type ?? physical) === physical
    )
      return [];
    return [
      diagnostic(
        "CATALOG_INVALID",
        "",
        `数据源「${source.id}」的列「${name}」声明为 ${label}，实际存储类型为 ${raw}`,
        "按实际存储类型修正目录声明，或重新发布类型一致的数据",
      ),
    ];
  });
  return [...ambiguous, ...declared];
}

/** Verifies every scanned source of a checked graph against its live DuckDB storage schema. */
export async function verifyScannedSources(
  conn: DuckDBConnection,
  checked: Pick<CheckedGraph, "nodes">,
): Promise<KernelDiagnostic[]> {
  const scanned = new Map(checked.nodes.flatMap((c) => (c.scan ? [[c.scan.source.id, c]] : [])));
  const diagnostics: KernelDiagnostic[] = [];
  for (const { scan } of scanned.values()) {
    const actual = await inspectPhysicalColumns(conn, scan!.source.table_ref);
    diagnostics.push(...physicalMismatches(scan!.source, actual));
  }
  return diagnostics;
}

/**
 * Verifies every catalog source against its live relation and stamps each column's exact storage
 * type, so integer keys prove lossless joins without hand-written declarations.
 */
export async function stampPhysicalTypes(
  instance: DuckDBInstance,
  catalog: Catalog,
  immutableVintage?: string,
): Promise<Catalog> {
  const conn = await instance.connect();
  try {
    const diagnostics: KernelDiagnostic[] = [];
    const sources: [string, SourceSpec][] = [];
    for (const [id, source] of Object.entries(catalog.sources)) {
      const actual = await inspectPhysicalColumns(conn, source.table_ref);
      diagnostics.push(...physicalMismatches(source, actual));
      const columns = Object.entries(source.columns).map(([name, c]) => {
        const hits = actual.get(name.toLowerCase());
        const physical = hits?.length === 1 ? mapDuckDbType(hits[0]!.type) : undefined;
        return [name, physical ? { ...c, physical_type: physical } : c] as const;
      });
      sources.push([id, { ...source, columns: Object.fromEntries(columns) }]);
    }
    if (diagnostics.length) throw new KernelError(diagnostics);
    return {
      ...(catalog.org_directory && { org_directory: catalog.org_directory }),
      ...(catalog.hierarchies && { hierarchies: catalog.hierarchies }),
      sources: Object.fromEntries(sources),
      ...(immutableVintage && { verified_vintage: immutableVintage }),
    };
  } finally {
    conn.closeSync();
  }
}

const INT_RE = /^-?\d+$/;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

/** Thrown when a 64-bit integer result exceeds JS IEEE-754 exact integer range (±2^53−1). */
export class UnsafeIntegerError extends Error {
  constructor(value: string) {
    super(`结果包含超出 JavaScript 安全整数精度（±2^53−1）的整数「${value}」，拒绝静默舍入`);
    this.name = "UnsafeIntegerError";
  }
}

export function coerceSafeScalar(value: unknown, scalar?: ScalarType): Scalar {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") {
    if (value < MIN_SAFE || value > MAX_SAFE) throw new UnsafeIntegerError(value.toString());
    return Number(value);
  }
  if (scalar === "number" && typeof value === "string") {
    const trimmed = value.trim();
    if (INT_RE.test(trimmed)) {
      const big = BigInt(trimmed);
      if (big < MIN_SAFE || big > MAX_SAFE) throw new UnsafeIntegerError(trimmed);
      return Number(big);
    }
    return Number(trimmed);
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  return String(value);
}

class ResultTooLargeError extends Error {
  constructor(readonly maxRows: number) {
    super("Result exceeds the row limit");
    this.name = "ResultTooLargeError";
  }
}

/** How a result of more than `maxRows` rows is refused, whether it is executing or already stored. */
export const resultTooLarge = (nodeId: string, maxRows: number): KernelDiagnostic =>
  diagnostic(
    "RESULT_TOO_LARGE",
    nodeId,
    `结果超过 ${maxRows} 行上限`,
    "请增加筛选条件、减少分组维度，或用 limit 收窄结果后重试",
  );

async function readRows(
  conn: DuckDBConnection,
  stmt: CompiledStatement,
  scalars: Record<string, ScalarType>,
  signal?: AbortSignal,
  maxRows?: number,
): Promise<ResultRow[]> {
  signal?.throwIfAborted();
  const reader =
    maxRows === undefined
      ? await conn.runAndReadAll(stmt.sql, stmt.params)
      : await conn.runAndReadUntil(stmt.sql, maxRows + 1, stmt.params);
  signal?.throwIfAborted();
  if (maxRows !== undefined && reader.currentRowCount > maxRows)
    throw new ResultTooLargeError(maxRows);
  return reader
    .getRowObjectsJson()
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, coerceSafeScalar(v, own(scalars, k))]),
      ),
    );
}

function gate(rows: ResultRow[], plan: CompiledPlan): { rows: KernelRow[]; suppressed: number } {
  const visible = plan.output_columns.map((c) => c.key);
  let suppressed = 0;
  const out = rows.map((row) => {
    const cells: KernelRow = {};
    for (const key of visible) {
      const value = own(row, key) ?? null;
      const flags = own(plan.column_suppression, key) ?? [];
      const hidden = flags.some((f) => own(row, f) === true);
      // A NULL flag is an unmatched left-join row: only a fabricated non-null value is masked.
      const unmatched =
        !hidden && flags.some((f) => own(row, f) === null || own(row, f) === undefined);
      if (hidden || (unmatched && value !== null)) {
        cells[key] = { value: null, suppressed: true };
        suppressed++;
      } else cells[key] = { value };
    }
    return cells;
  });
  return { rows: out, suppressed };
}

/**
 * Type-checks, compiles and runs a unit against DuckDB on a dedicated connection. Every run uses a
 * fresh 256-bit pseudonymization salt, so pseudonyms match across scans of one run only.
 */
export async function executeUnit(input: ExecuteInput): Promise<ExecuteResult> {
  const { signal, max_rows } = input;
  signal?.throwIfAborted();
  if (max_rows !== undefined && (!Number.isSafeInteger(max_rows) || max_rows < 0))
    throw new RangeError("max_rows 必须为非负安全整数");
  const check = typeCheck({
    unit: input.unit,
    catalog: input.catalog,
    policy: input.policy,
    registry: input.registry,
    viewer: input.viewer,
    clock: input.clock,
    manifest: input.manifest,
    params: input.params,
    group_by: input.group_by,
    require_aggregated: input.require_aggregated,
  });
  if (!check.ok) return { ok: false, diagnostics: check.diagnostics };
  const checked = check.checked;
  for (const c of checked.output_columns)
    if (own(checked.output.type.columns, c.key)?.identity?.class === "join_only_pseudonym")
      throw new Error("Output gate invariant violated: pseudonym column reached the output");
  const salt = randomBytes(32).toString("hex");
  const plan = compileGraph(checked, salt);
  const conn = await input.instance.connect();
  let rows: ResultRow[];
  const interrupt = () => conn.interrupt();
  const censored: CensoredCount[] = [];
  try {
    signal?.throwIfAborted();
    signal?.addEventListener("abort", interrupt, { once: true });
    const mismatches =
      input.catalog.verified_vintage === input.manifest.vintage
        ? []
        : await verifyScannedSources(conn, checked);
    if (mismatches.length) return { ok: false, diagnostics: mismatches };
    signal?.throwIfAborted();
    input.onDataRead?.(Object.keys(checked.accessed_sources).sort());
    for (const probe of plan.censor_probes) {
      const counts = await readRows(conn, probe, { n: "number", distinct_n: "number" }, signal);
      for (const point of checked.clock.points) {
        const match = counts.find((row) => row.label === point.label);
        const count = Number(match?.n ?? 0);
        const distinct = match?.distinct_n !== undefined ? Number(match.distinct_n) : count;
        const hidden =
          !!probe.k_anonymity &&
          count > 0 &&
          (count < probe.k_anonymity || distinct < probe.k_anonymity);
        censored.push({
          node_id: probe.node_id,
          clock_label: point.label,
          count: hidden ? null : count,
          ...(hidden && { suppressed: true as const }),
          amount: probe.amount,
          unit: probe.unit,
        });
      }
    }
    rows = await readRows(conn, plan.main, plan.output_scalars, signal, max_rows);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof UnsafeIntegerError)
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            "TYPE_MISMATCH",
            checked.output.node.id,
            error.message,
            "请将该 64 位整数标识转为字符串列（VARCHAR）存储或输出",
          ),
        ],
      };
    if (error instanceof ResultTooLargeError)
      return { ok: false, diagnostics: [resultTooLarge(checked.output.node.id, error.maxRows)] };
    throw error;
  } finally {
    signal?.removeEventListener("abort", interrupt);
    conn.closeSync();
  }
  const { rows: gated, suppressed } = gate(rows, plan);
  const meta: ExecutionTrace = {
    vintage: input.manifest.vintage,
    clock_points: checked.clock.points.map((p) => p.label),
    effective_watermarks: checked.effective_watermarks,
    censored_counts: censored,
    suppressed_cell_count: suppressed,
  };
  const unit = checked.unit;
  const audit: AuditRecord = {
    audit_id: randomUUID(),
    viewer_id: input.viewer.viewer_id,
    unit_id: unit.id,
    unit_version: unit.version,
    unit_status: unit.status,
    vintage: meta.vintage,
    effective_watermarks: meta.effective_watermarks,
    clock_points: meta.clock_points,
    censored_counts: censored,
    suppressed_cell_count: suppressed,
    executed_at: new Date().toISOString(),
  };
  return {
    ok: true,
    result: {
      columns: plan.output_columns,
      rows: gated,
      meta,
      audit,
      reading: input.reading ?? buildDefinition(checked),
      run_facts: buildRunFacts(checked, meta, input.view_filters, input.reading && {}),
      checked,
      sql: plan.main.sql,
    },
  };
}

export interface AssertionOutcome {
  id: string;
  passed: boolean;
  actual: Scalar | undefined;
  expected: number;
  /** Why the assertion is undecidable, when it is not simply a different figure. */
  detail?: string;
}

/** Re-runs a unit's regression assertions; each assertion fixes its own clock, grouping and params. */
export async function verifyAssertions(
  input: Omit<ExecuteInput, "clock" | "params" | "group_by">,
): Promise<
  { ok: true; outcomes: AssertionOutcome[] } | { ok: false; diagnostics: KernelDiagnostic[] }
> {
  const outcomes: AssertionOutcome[] = [];
  for (const a of input.unit.assertions ?? []) {
    const run = await executeUnit({
      ...input,
      clock: a.clock,
      group_by: a.group_by,
      params: a.params,
    });
    if (!run.ok) return run;
    const near = (actual: number) => Math.abs(actual - a.expect) <= (a.tolerance ?? 1e-9);
    outcomes.push({ id: a.id, ...checkCell(run.result.rows, a, near) });
  }
  return { ok: true, outcomes };
}

/** Holds the one cell `row_where` and `column` name against the value expected there. */
export function checkCell(
  rows: readonly KernelRow[],
  { row_where = {}, column, expect }: Pick<RegressionAssertion, "row_where" | "column" | "expect">,
  holds: (actual: number) => boolean,
): Omit<AssertionOutcome, "id"> {
  const matched = rows.filter((row) =>
    Object.entries(row_where).every(([k, v]) => own(row, k)?.value === v),
  );
  if (matched.length > 1) {
    const detail = `row_where 命中 ${matched.length} 行，无法确定核对哪一行；请补充条件使其唯一`;
    return { passed: false, actual: undefined, expected: expect, detail };
  }
  const [row] = matched;
  const actual = row ? own(row, column)?.value : undefined;
  const passed = typeof actual === "number" && holds(actual);
  return { passed, actual, expected: expect };
}

interface InvariantOutcome {
  id: string;
  passed: boolean;
  scope: UnitInvariant["scope"];
  detail: string;
}

function parseIsoDay(value: Scalar): Date | undefined {
  if (typeof value !== "string") return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : undefined;
}

class InvariantTypeError extends Error {}

function isFiniteNum(v: Scalar): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Pure SQL-3VL evaluator over one gated `KernelRow`; rejects cross-type coercions and non-finite numbers. */
function evalRowExpr(e: Expr, row: KernelRow): Scalar {
  switch (e.kind) {
    case "lit":
      if (typeof e.value === "number" && !Number.isFinite(e.value))
        throw new InvariantTypeError(`字面量 ${String(e.value)} 不是有限数值`);
      return e.value;
    case "col": {
      const v = own(row, e.name)?.value ?? null;
      if (typeof v === "number" && !Number.isFinite(v))
        throw new InvariantTypeError(`列「${e.name}」包含非有限数值 ${String(v)}`);
      return v;
    }
    case "unary": {
      const v = evalRowExpr(e.arg, row);
      if (e.op === "is_null") return v === null;
      if (e.op === "is_not_null") return v !== null;
      if (v === null) return null;
      if (typeof v !== "boolean")
        throw new InvariantTypeError(`逻辑非 NOT 的操作数不是布尔值（${typeof v}）`);
      return !v;
    }
    case "binary": {
      const l = evalRowExpr(e.left, row);
      const r = evalRowExpr(e.right, row);
      if (e.op === "and" || e.op === "or") {
        if (l !== null && typeof l !== "boolean")
          throw new InvariantTypeError(`逻辑运算「${e.op}」左侧不是布尔值（${typeof l}）`);
        if (r !== null && typeof r !== "boolean")
          throw new InvariantTypeError(`逻辑运算「${e.op}」右侧不是布尔值（${typeof r}）`);
        if (e.op === "and") {
          if (l === false || r === false) return false;
          return l === true && r === true ? true : null;
        }
        if (l === true || r === true) return true;
        return l === false && r === false ? false : null;
      }
      if (l === null || r === null) return null;
      switch (e.op) {
        case "+":
        case "-":
        case "*":
        case "/":
        case "safe_div": {
          if (!isFiniteNum(l) || !isFiniteNum(r))
            throw new InvariantTypeError(`算术运算「${e.op}」的两侧须为有限数值`);
          if ((e.op === "/" || e.op === "safe_div") && r === 0) return null;
          const out = e.op === "+" ? l + r : e.op === "-" ? l - r : e.op === "*" ? l * r : l / r;
          if (!Number.isFinite(out))
            throw new InvariantTypeError(`算术运算「${e.op}」产生了非有限数值`);
          return out;
        }
        case "eq":
        case "neq": {
          if (typeof l !== typeof r)
            throw new InvariantTypeError(
              `比较运算「${e.op}」两侧类型不一致（${typeof l} 与 ${typeof r}）`,
            );
          return e.op === "eq" ? l === r : l !== r;
        }
        case "gt":
        case "gte":
        case "lt":
        case "lte": {
          if (typeof l !== typeof r || (typeof l !== "number" && typeof l !== "string"))
            throw new InvariantTypeError(
              `有序比较「${e.op}」两侧须为同类型数值或文本（当前 ${typeof l} 与 ${typeof r}）`,
            );
          return e.op === "gt" ? l > r : e.op === "gte" ? l >= r : e.op === "lt" ? l < r : l <= r;
        }
      }
      return null;
    }
    case "in_set": {
      const arg = evalRowExpr(e.arg, row);
      if (arg === null) return null;
      let sawNull = false;
      for (const item of e.values) {
        const v = evalRowExpr(item, row);
        if (v === null) sawNull = true;
        else if (typeof v !== typeof arg)
          throw new InvariantTypeError(
            `IN 集合元素类型与待比较值不一致（${typeof arg} 与 ${typeof v}）`,
          );
        else if (v === arg) return true;
      }
      return sawNull ? null : false;
    }
    case "contains": {
      const arg = evalRowExpr(e.arg, row);
      const val = evalRowExpr(e.value, row);
      return arg === null || val === null ? null : String(arg).includes(String(val));
    }
    case "case_when": {
      for (const b of e.branches) {
        const cond = evalRowExpr(b.when, row);
        if (cond !== null && typeof cond !== "boolean")
          throw new InvariantTypeError(`CASE WHEN 条件不是布尔值（${typeof cond}）`);
        if (cond === true) return evalRowExpr(b.result, row);
      }
      return e.else ? evalRowExpr(e.else, row) : null;
    }
    case "coalesce": {
      for (const a of e.args) {
        const v = evalRowExpr(a, row);
        if (v !== null) return v;
      }
      return null;
    }
    case "extract": {
      const d = parseIsoDay(evalRowExpr(e.arg, row));
      if (!d) return null;
      return e.part === "year" ? d.getUTCFullYear() : d.getUTCMonth() + 1;
    }
    case "date_trunc": {
      const d = parseIsoDay(evalRowExpr(e.arg, row));
      if (!d) return null;
      return periodStart(d.toISOString().slice(0, 10), e.unit);
    }
    case "date_diff": {
      const from = parseIsoDay(evalRowExpr(e.from, row));
      const to = parseIsoDay(evalRowExpr(e.to, row));
      return from && to
        ? elapsedUnits(from.toISOString().slice(0, 10), to.toISOString().slice(0, 10), e.unit)
        : null;
    }
    default:
      throw new InvariantTypeError(`行级不变量不支持表达式类型「${e.kind}」`);
  }
}

/** Verifies every declared algebraic row/table invariant of a unit; caches runs per (clock, group_by, params). */
export async function verifyInvariants(
  input: Omit<ExecuteInput, "clock" | "params" | "group_by">,
): Promise<
  { ok: true; outcomes: InvariantOutcome[] } | { ok: false; diagnostics: KernelDiagnostic[] }
> {
  const outcomes: InvariantOutcome[] = [];
  const cache = new Map<string, ExecutionResult>();
  for (const inv of input.unit.invariants ?? []) {
    const key = JSON.stringify({
      clock: inv.clock,
      group_by: inv.group_by,
      params: inv.params ?? {},
    });
    let res = cache.get(key);
    if (!res) {
      const run = await executeUnit({
        ...input,
        clock: inv.clock,
        group_by: inv.group_by,
        params: inv.params,
      });
      if (!run.ok) return run;
      res = run.result;
      cache.set(key, res);
    }
    const cols = new Set(res.columns.map((c) => c.key));
    if (inv.scope === "row") {
      const refs = [...new Set(exprColumns(inv.expr))];
      const missing = refs.filter((c) => !cols.has(c));
      if (missing.length) {
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "row",
          detail: `输出中缺少不变量引用的列：${missing.join("、")}`,
        });
        continue;
      }
      const minRows = inv.min_rows ?? 1;
      if (res.rows.length < minRows) {
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "row",
          detail: `结果仅 ${res.rows.length} 行，少于最少行数 ${minRows}`,
        });
        continue;
      }
      let checked = 0;
      let satisfied = 0;
      let skipped = 0;
      let failedDetail: string | undefined;
      for (const [idx, row] of res.rows.entries()) {
        if (refs.some((c) => own(row, c)?.suppressed)) {
          skipped++;
          continue;
        }
        checked++;
        let val: Scalar;
        try {
          val = evalRowExpr(inv.expr, row);
        } catch (error) {
          if (error instanceof InvariantTypeError) {
            failedDetail = `第 ${idx + 1} 行求值错误：${error.message}`;
            break;
          }
          throw error;
        }
        if (val !== true && val !== false && val !== null) {
          failedDetail = `第 ${idx + 1} 行求值结果为非布尔值 ${JSON.stringify(val)}（行级不变量必须返回布尔表达式）`;
          break;
        }
        if (val === false) {
          const preview = refs.map((c) => `${c}=${JSON.stringify(own(row, c)?.value)}`).join("，");
          failedDetail = `第 ${idx + 1} 行不满足不变量（${preview}）`;
          break;
        }
        if (val === true) satisfied++;
      }
      if (failedDetail)
        outcomes.push({ id: inv.id, passed: false, scope: "row", detail: failedDetail });
      else if (checked < minRows)
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "row",
          detail: `仅 ${checked} 行可校验（跳过 ${skipped} 行隐藏单元格），少于最少行数 ${minRows}`,
        });
      else if (minRows > 0 && satisfied === 0)
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "row",
          detail: `已校验 ${checked} 行但结果全部为 NULL（0 行求值为 TRUE），拒绝空真通过`,
        });
      else
        outcomes.push({
          id: inv.id,
          passed: true,
          scope: "row",
          detail: `已校验 ${checked} 行（${satisfied} 行明确满足${skipped ? `，跳过 ${skipped} 行隐藏单元格` : ""}）`,
        });
      continue;
    }

    // Table-scoped invariant
    let actual: number;
    let skipped = "";
    if (inv.op === "row_count") {
      actual = res.rows.length;
    } else {
      const colName = inv.column!;
      if (!cols.has(colName)) {
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "table",
          detail: `输出中缺少不变量引用的列「${colName}」`,
        });
        continue;
      }
      let badValue: string | undefined;
      const nums: number[] = [];
      let suppressedCount = 0;
      let nullCount = 0;
      for (const row of res.rows) {
        const cell = own(row, colName);
        if (cell?.suppressed) {
          suppressedCount++;
          continue;
        }
        if (!cell || cell.value === null) {
          nullCount++;
          continue;
        }
        if (typeof cell.value !== "number" || !Number.isFinite(cell.value)) {
          badValue = String(cell.value);
          break;
        }
        nums.push(cell.value);
      }
      if (badValue !== undefined) {
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "table",
          detail: `列「${colName}」包含非法或非有限数值（${badValue}）`,
        });
        continue;
      }
      const left = [
        ...(suppressedCount ? [`${suppressedCount} 个隐藏单元格`] : []),
        ...(nullCount ? [`${nullCount} 个空值`] : []),
      ].join("、");
      if (left) skipped = `（跳过 ${left}）`;
      if (!nums.length) {
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "table",
          detail: `列「${colName}」无有效非空数值，无法计算 ${inv.op}${skipped}`,
        });
        continue;
      }
      if (inv.op === "sum" && suppressedCount) {
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "table",
          detail: `列「${colName}」有 ${left}，合计不完整，无法核对`,
        });
        continue;
      }
      if (inv.op === "sum") {
        actual = nums.reduce((a, b) => a + b, 0);
      } else if (inv.op === "min") {
        actual = nums[0]!;
        for (let i = 1; i < nums.length; i++) if (nums[i]! < actual) actual = nums[i]!;
      } else {
        actual = nums[0]!;
        for (let i = 1; i < nums.length; i++) if (nums[i]! > actual) actual = nums[i]!;
      }
    }
    const tol = inv.tolerance ?? (inv.expect !== undefined ? 1e-9 : 0);
    let passed = true;
    let boundText = "";
    if (inv.expect !== undefined) {
      passed = Math.abs(actual - inv.expect) <= tol;
      boundText = `期望 ${inv.expect}（容差 ${tol}）`;
    } else {
      const parts: string[] = [];
      if (inv.min !== undefined) {
        if (actual < inv.min - tol) passed = false;
        parts.push(`>= ${inv.min}`);
      }
      if (inv.max !== undefined) {
        if (actual > inv.max + tol) passed = false;
        parts.push(`<= ${inv.max}`);
      }
      boundText = parts.join(" 且 ");
    }
    outcomes.push({
      id: inv.id,
      passed,
      scope: "table",
      detail: `${inv.op}${inv.column ? `(${inv.column})` : ""} = ${actual}${skipped}，${boundText}`,
    });
  }
  return { ok: true, outcomes };
}
