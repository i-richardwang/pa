import { randomBytes, randomUUID } from "node:crypto";
import type { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import type { Catalog, PublicationManifest } from "./catalog.ts";
import {
  compileGraph,
  quoteIdent,
  sqlType,
  type CompiledPlan,
  type CompiledStatement,
  type PluginStage,
} from "./compiler.ts";
import type { AnalysisUnit, RegressionAssertion, UnitResolver } from "./ir.ts";
import { diffUnits } from "./lifecycle.ts";
import { narrateGraph } from "./narrator.ts";
import type { ClockSpec } from "./temporal.ts";
import { CLOCK_LABEL, CLOCK_POINT, typeCheck, type CheckedGraph } from "./type_checker.ts";
import {
  diagnostic,
  type AuditRecord,
  type CensoredCount,
  type ExecutionMeta,
  type KernelDiagnostic,
  type KernelRow,
  type NarrativeReport,
  type OutputColumn,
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

export interface ExecuteInput {
  instance: DuckDBInstance;
  unit: AnalysisUnit;
  catalog: Catalog;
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

function coerce(value: unknown, scalar: ScalarType | undefined): Scalar {
  if (value === null || value === undefined) return null;
  if (scalar === "number" && typeof value === "string") return Number(value);
  if (typeof value === "bigint") return Number(value);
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
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, coerce(v, scalars[k])])),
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
  const clockOf = (row: PluginRow) => (stage.internal.clock ? String(row[CLOCK_POINT] ?? "") : "");
  const keyOf = (row: PluginRow) =>
    JSON.stringify([clockOf(row), ...stage.internal.key_columns.map((k) => row[k] ?? null)]);
  for (const flag of stage.internal.suppression_flags) {
    const flaggedKeys = new Set<string>();
    const clockRows = new Map<string, { all: number; flagged: number }>();
    for (const row of input) {
      const on = row[flag] === true;
      if (on) flaggedKeys.add(keyOf(row));
      const tally = clockRows.get(clockOf(row)) ?? { all: 0, flagged: 0 };
      tally.all++;
      if (on) tally.flagged++;
      clockRows.set(clockOf(row), tally);
    }
    for (const row of output) {
      if (row[flag] === true) continue;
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
      if (!(c.name in row) || !scalarMatches(row[c.name] ?? null, c.scalar))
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
      columns.map((c) => row[c.name] ?? null),
    );
}

function gate(rows: PluginRow[], plan: CompiledPlan): { rows: KernelRow[]; suppressed: number } {
  const visible = plan.output_columns.map((c) => c.key);
  let suppressed = 0;
  const out = rows.map((row) => {
    const cells: KernelRow = {};
    for (const key of visible) {
      const value = row[key] ?? null;
      const flags = plan.column_suppression[key] ?? [];
      const hidden = flags.some((f) => row[f] === true);
      // A NULL flag is an unmatched left-join row: only a fabricated non-null value is masked.
      const unmatched = !hidden && flags.some((f) => row[f] === null || row[f] === undefined);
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
  const check = typeCheck({
    unit: input.unit,
    catalog: input.catalog,
    registry: input.registry,
    viewer: input.viewer,
    clock: input.clock,
    manifest: input.manifest,
    params: input.params,
    require_aggregated: input.require_aggregated,
  });
  if (!check.ok) return { ok: false, diagnostics: check.diagnostics };
  const checked = check.checked;
  const plugins = input.plugins ?? {};
  const missing = checked.nodes.filter(
    (c) => c.node.op === "transform_plugin" && !Object.hasOwn(plugins, c.node.plugin_id),
  );
  if (missing.length)
    return {
      ok: false,
      diagnostics: missing.map((c) =>
        diagnostic(
          "PLUGIN_NOT_REGISTERED",
          c.node.id,
          `插件「${c.node.op === "transform_plugin" ? c.node.plugin_id : ""}」未在宿主注册`,
          "请先在执行器的 plugins 中注册该插件的纯函数实现",
        ),
      ),
    };
  for (const c of checked.output_columns)
    if (checked.output.type.columns[c.key]?.identity?.class === "join_only_pseudonym")
      throw new Error("Output gate invariant violated: pseudonym column reached the output");
  const salt = randomBytes(32).toString("hex");
  const plan = compileGraph(checked, salt);
  const conn = await input.instance.connect();
  let rows: PluginRow[];
  const censored: CensoredCount[] = [];
  try {
    for (const stage of plan.plugin_stages) {
      try {
        await runPluginStage(conn, stage, plugins[stage.plugin_id]!);
      } catch (error) {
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
  let diff: string | undefined;
  if (unit.status === "derived" && unit.lineage) {
    const parent = input.registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version);
    if (parent) diff = diffUnits(parent, unit, input.registry).summary;
  }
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
      narrative: narrateGraph(checked, meta, diff ? { diff_from_certified: diff } : {}),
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
    const actual = row?.[a.column]?.value;
    const passed =
      typeof actual === "number" && Math.abs(actual - a.expect) <= (a.tolerance ?? 1e-9);
    outcomes.push({ id: a.id, passed, actual, expected: a.expect });
  }
  return { ok: true, outcomes };
}

function matches(row: KernelRow, a: RegressionAssertion): boolean {
  return Object.entries(a.row_where ?? {}).every(([k, v]) => row[k]?.value === v);
}
