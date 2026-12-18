import { randomBytes, randomUUID } from "node:crypto";
import type { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import type { Catalog, PublicationManifest, SourceSpec } from "./catalog.ts";
import {
  compileGraph,
  quoteIdent,
  sqlType,
  tableSql,
  type CompiledPlan,
  type CompiledStatement,
  type PluginStage,
} from "./compiler.ts";
import {
  exprColumns,
  type AnalysisUnit,
  type Expr,
  type RegressionAssertion,
  type UnitInvariant,
  type UnitResolver,
} from "./ir.ts";
import { derivedSummary } from "./lifecycle.ts";
import { narrateGraph, type NarrateOptions } from "./narrator.ts";
import type { GovernancePolicy } from "./policy.ts";
import type { ClockSpec } from "./temporal.ts";
import { CLOCK_LABEL, CLOCK_POINT, typeCheck, type CheckedGraph } from "./type_checker.ts";
import {
  diagnostic,
  KernelError,
  own,
  PHYSICAL_SCALAR,
  type AuditRecord,
  type CensoredCount,
  type ExecutionMeta,
  type KernelDiagnostic,
  type KernelRow,
  type NarrativeReport,
  type OutputColumn,
  type PhysicalScalarType,
  type Scalar,
  type ScalarType,
  type ViewerContext,
} from "./types.ts";

export type PluginRow = Record<string, Scalar>;
/** Host pure function; it must return every `__`-prefixed kernel column of each row unchanged. */
export type PluginFn = (
  rows: PluginRow[],
  config: Record<string, unknown>,
) => PluginRow[] | Promise<PluginRow[]>;

export interface ExecuteInput extends NarrateOptions {
  instance: DuckDBInstance;
  unit: AnalysisUnit;
  catalog: Catalog;
  /** Live governance the catalog is read under (defaults to the catalog's inline policy). */
  policy?: GovernancePolicy;
  registry: UnitResolver;
  viewer: ViewerContext;
  clock: ClockSpec;
  manifest: PublicationManifest;
  params?: Record<string, unknown>;
  plugins?: Record<string, PluginFn>;
  /** Forwarded to the type checker; services that persist or return results set it. */
  require_aggregated?: boolean;
}

export interface ExecutionResult {
  columns: OutputColumn[];
  rows: KernelRow[];
  meta: ExecutionMeta;
  audit: AuditRecord;
  narrative: NarrativeReport;
  checked: CheckedGraph;
  /** Main SQL statement; the session salt is a bound parameter and never appears in it. */
  sql: string;
}

export type ExecuteResult =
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
  checked: CheckedGraph,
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
    return { sources: Object.fromEntries(sources) };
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

async function readRows(
  conn: DuckDBConnection,
  stmt: CompiledStatement,
  scalars: Record<string, ScalarType>,
): Promise<PluginRow[]> {
  const reader = await conn.runAndReadAll(stmt.sql, stmt.params);
  return reader
    .getRowObjectsJson()
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, coerceSafeScalar(v, own(scalars, k))]),
      ),
    );
}

function scalarMatches(value: Scalar, scalar: ScalarType): boolean {
  if (value === null) return true;
  if (scalar === "number") return typeof value === "number" && Number.isFinite(value);
  if (scalar === "boolean") return typeof value === "boolean";
  return typeof value === "string";
}

class PluginOutputError extends Error {}

/**
 * A plugin may drop or regroup rows but never clear a suppression flag: a TRUE flag on any input
 * row stays TRUE on every output row with the same clock point and unprotected dimension key, and
 * on every output row of a clock point where all input rows were suppressed.
 */
function assertFlagsKept(input: PluginRow[], output: PluginRow[], stage: PluginStage): void {
  const clockOf = (row: PluginRow) =>
    stage.internal.clock ? String(own(row, CLOCK_POINT) ?? "") : "";
  const keyOf = (row: PluginRow) =>
    JSON.stringify([clockOf(row), ...stage.internal.key_columns.map((k) => own(row, k) ?? null)]);
  for (const flag of stage.internal.suppression_flags) {
    const flaggedKeys = new Set<string>();
    const clockRows = new Map<string, { all: number; flagged: number }>();
    for (const row of input) {
      const on = own(row, flag) === true;
      if (on) flaggedKeys.add(keyOf(row));
      const tally = clockRows.get(clockOf(row)) ?? { all: 0, flagged: 0 };
      tally.all++;
      if (on) tally.flagged++;
      clockRows.set(clockOf(row), tally);
    }
    for (const row of output) {
      if (own(row, flag) === true) continue;
      const tally = clockRows.get(clockOf(row));
      if (flaggedKeys.has(keyOf(row)) || (tally && tally.all === tally.flagged))
        throw new PluginOutputError(`插件不得清除匿名保护标记「${flag}」`);
    }
  }
}

async function runPluginStage(
  conn: DuckDBConnection,
  stage: PluginStage,
  fn: PluginFn,
): Promise<void> {
  const rows = await readRows(conn, stage.input, stage.input_scalars);
  const output = await fn(
    rows.map((r) => ({ ...r })),
    structuredClone(stage.config),
  );
  const flags = stage.internal.suppression_flags;
  const columns = [
    ...(stage.internal.clock
      ? [
          { name: CLOCK_POINT, scalar: "date" as const },
          { name: CLOCK_LABEL, scalar: "string" as const },
        ]
      : []),
    ...stage.columns,
    ...flags.map((name) => ({ name, scalar: "boolean" as const })),
  ];
  if (!Array.isArray(output)) throw new PluginOutputError("插件必须返回行数组");
  for (const row of output) {
    if (typeof row !== "object" || row === null) throw new PluginOutputError("插件返回了非对象行");
    for (const c of columns)
      if (!Object.hasOwn(row, c.name) || !scalarMatches(own(row, c.name) ?? null, c.scalar))
        throw new PluginOutputError(`插件输出缺少字段「${c.name}」或类型不符`);
  }
  assertFlagsKept(rows, output, stage);
  const table = quoteIdent(stage.table);
  await conn.run(
    `CREATE TEMP TABLE ${table} (${columns.map((c) => `${quoteIdent(c.name)} ${sqlType(c.scalar)}`).join(", ")})`,
  );
  const insert = `INSERT INTO ${table} VALUES (${columns.map((c, i) => (c.scalar === "date" || c.scalar === "timestamp" ? `CAST($${i + 1} AS ${sqlType(c.scalar)})` : `$${i + 1}`)).join(", ")})`;
  for (const row of output)
    await conn.run(
      insert,
      columns.map((c) => own(row, c.name) ?? null),
    );
}

function gate(rows: PluginRow[], plan: CompiledPlan): { rows: KernelRow[]; suppressed: number } {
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
  const plugins = input.plugins ?? {};
  const check = typeCheck({
    unit: input.unit,
    catalog: input.catalog,
    policy: input.policy,
    registry: input.registry,
    viewer: input.viewer,
    clock: input.clock,
    manifest: input.manifest,
    params: input.params,
    plugin_ids: Object.keys(plugins),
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
  let rows: PluginRow[];
  const censored: CensoredCount[] = [];
  try {
    // Every scanned table must still hold the storage types its checked plan relied on.
    const mismatches = await verifyScannedSources(conn, checked);
    if (mismatches.length) return { ok: false, diagnostics: mismatches };
    for (const stage of plan.plugin_stages) {
      try {
        await runPluginStage(conn, stage, own(plugins, stage.plugin_id)!);
      } catch (error) {
        if (error instanceof UnsafeIntegerError)
          return {
            ok: false,
            diagnostics: [
              diagnostic(
                "TYPE_MISMATCH",
                stage.node_id,
                error.message,
                "请将该 64 位整数标识转为字符串列（VARCHAR）存储或输出",
              ),
            ],
          };
        if (!(error instanceof PluginOutputError)) throw error;
        return {
          ok: false,
          diagnostics: [
            diagnostic(
              "PLUGIN_OUTPUT_INVALID",
              stage.node_id,
              `插件「${stage.plugin_id}」的输出不符合声明：${error.message}`,
              "插件须按 output_schema 返回字段，并原样保留内核内部字段",
            ),
          ],
        };
      }
    }
    for (const probe of plan.censor_probes) {
      const counts = await readRows(conn, probe, { n: "number", distinct_n: "number" });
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
    rows = await readRows(conn, plan.main, plan.output_scalars);
  } catch (error) {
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
    throw error;
  } finally {
    conn.closeSync();
  }
  const { rows: gated, suppressed } = gate(rows, plan);
  const meta: ExecutionMeta = {
    vintage: input.manifest.vintage,
    clock_points: checked.clock.points.map((p) => p.label),
    effective_watermarks: checked.effective_watermarks,
    censored_counts: censored,
    suppressed_cell_count: suppressed,
  };
  const unit = checked.unit;
  const diff =
    unit.status === "derived"
      ? (derivedSummary(unit, input.registry) ?? input.diff_from_certified)
      : undefined;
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
      narrative: narrateGraph(checked, meta, {
        diff_from_certified: diff,
        metric_contexts: input.metric_contexts,
        active_filters: input.active_filters,
        metric_formulas: input.metric_formulas,
      }),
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
}

/** Re-runs a unit's regression assertions; each assertion fixes its own clock and params. */
export async function verifyAssertions(
  input: Omit<ExecuteInput, "clock" | "params">,
): Promise<
  { ok: true; outcomes: AssertionOutcome[] } | { ok: false; diagnostics: KernelDiagnostic[] }
> {
  const outcomes: AssertionOutcome[] = [];
  for (const a of input.unit.assertions ?? []) {
    const run = await executeUnit({ ...input, clock: a.clock, params: a.params });
    if (!run.ok) return run;
    const row = run.result.rows.find((r) => matches(r, a));
    const actual = row ? own(row, a.column)?.value : undefined;
    const passed =
      typeof actual === "number" && Math.abs(actual - a.expect) <= (a.tolerance ?? 1e-9);
    outcomes.push({ id: a.id, passed, actual, expected: a.expect });
  }
  return { ok: true, outcomes };
}

function matches(row: KernelRow, a: RegressionAssertion): boolean {
  return Object.entries(a.row_where ?? {}).every(([k, v]) => own(row, k)?.value === v);
}

export interface InvariantOutcome {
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
      const y = String(d.getUTCFullYear()).padStart(4, "0");
      const m = e.unit === "year" ? "01" : String(d.getUTCMonth() + 1).padStart(2, "0");
      return `${y}-${m}-01`;
    }
    case "date_diff": {
      const from = parseIsoDay(evalRowExpr(e.from, row));
      const to = parseIsoDay(evalRowExpr(e.to, row));
      if (!from || !to) return null;
      if (e.unit === "day") return Math.round((to.getTime() - from.getTime()) / 86_400_000);
      if (e.unit === "year") return to.getUTCFullYear() - from.getUTCFullYear();
      return (
        (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth())
      );
    }
    default:
      throw new InvariantTypeError(`行级不变量不支持表达式类型「${e.kind}」`);
  }
}

/** Verifies every declared algebraic row/table invariant of a unit; caches runs per (clock, params). */
export async function verifyInvariants(
  input: Omit<ExecuteInput, "clock" | "params">,
): Promise<
  { ok: true; outcomes: InvariantOutcome[] } | { ok: false; diagnostics: KernelDiagnostic[] }
> {
  const outcomes: InvariantOutcome[] = [];
  const cache = new Map<string, ExecutionResult>();
  for (const inv of input.unit.invariants ?? []) {
    const key = JSON.stringify({ clock: inv.clock, params: inv.params ?? {} });
    let res = cache.get(key);
    if (!res) {
      const run = await executeUnit({ ...input, clock: inv.clock, params: inv.params });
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
      for (const row of res.rows) {
        const cell = own(row, colName);
        if (!cell || cell.suppressed || cell.value === null) continue;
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
      if (!nums.length) {
        outcomes.push({
          id: inv.id,
          passed: false,
          scope: "table",
          detail: `列「${colName}」无有效非空数值，无法计算 ${inv.op}`,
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
      detail: `${inv.op}${inv.column ? `(${inv.column})` : ""} = ${actual}，${boundText}`,
    });
  }
  return { ok: true, outcomes };
}
