import { randomBytes } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type Catalog,
  type CheckedGraph,
  type CheckedNode,
  CLOCK_LABEL,
  coerceSafeScalar,
  compileGraph,
  type DrillLineage,
  type GovernancePolicy,
  type PublicationManifest,
  quoteIdent,
  type Scalar,
  ScalarSchema,
  typeCheck,
  type UnitResolver,
  UnsafeIntegerError,
  type ViewerContext,
  verifyScannedSources,
} from "@pa/kernel";
import type { DrilldownColumn, DrilldownPage } from "@pa/kernel/protocol";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { narrowPrincipal } from "../platform/principal.ts";
import type { AuditService } from "./audit_service.ts";
import { runIdOf } from "./audit_service.ts";
import { KernelRequestError, kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import type { KernelRunRecord, KernelStore } from "./store.ts";
import type { UnitRepository } from "./unit_repository.ts";
import { savedOrgFilters, type ViewService } from "./view_service.ts";

export const DRILLDOWN_DEFAULT_LIMIT = 25;
export const DRILLDOWN_MAX_LIMIT = 100;

const scalar = ScalarSchema;
export const inspectRecordsInput = z.strictObject({
  run_id: z.string().min(1).max(200),
  search: z.string().trim().max(200).optional(),
  sort_by: z.string().min(1).max(200).optional(),
  sort_dir: z.enum(["asc", "desc"]).optional(),
  cell_coordinates: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), scalar),
  clock_label: z.string().min(1).max(40).optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(DRILLDOWN_MAX_LIMIT).default(DRILLDOWN_DEFAULT_LIMIT),
});
export type InspectRecordsInput = z.input<typeof inspectRecordsInput>;

interface DrilldownContext {
  viewer: ViewerContext;
  catalog: Catalog;
  policy: GovernancePolicy;
  manifest: PublicationManifest;
  registry: UnitResolver;
  instance: DuckDBInstance;
}

function unavailable(message: string): KernelRequestError {
  return kernelErrors.forbidden(`该单元格不支持明细下钻：${message}`);
}

function assertDrillable(checked: CheckedGraph): { lineage: DrillLineage; pre: CheckedNode } {
  const out = checked.output.type;
  const lineage = out.layer === "cohort" ? out.drill_source : undefined;
  if (!lineage)
    throw unavailable(
      "结果不是单一聚合在实体粒度明细上的汇总，或汇总后经过了筛选、关联、窗口或合并",
    );
  const pre = checked.nodes.find((c) => c.node.id === lineage.pre_node_id);
  if (!pre) throw unavailable("找不到汇总前的明细关系");
  return { lineage, pre };
}

/** Whether cells of this checked result can be expanded into entity records at all. */
export function canDrilldown(checked: CheckedGraph): boolean {
  try {
    assertDrillable(checked);
    return true;
  } catch (error) {
    if (error instanceof KernelRequestError) return false;
    throw error;
  }
}

function cellMatches(
  run: KernelRunRecord,
  coordinates: Record<string, Scalar>,
  clockLabel: string | undefined,
): "visible" | "suppressed" | "missing" | "unknown" {
  const keys = new Set(run.payload.columns.map((c) => c.key));
  const wanted: Record<string, Scalar> = { ...coordinates };
  if (clockLabel !== undefined && keys.has(CLOCK_LABEL)) wanted[CLOCK_LABEL] = clockLabel;
  if (!Object.keys(wanted).every((k) => keys.has(k))) return "unknown";
  const row = run.payload.rows.find((r) =>
    Object.entries(wanted).every(([k, v]) => (r[k]?.value ?? null) === v),
  );
  if (!row) return "missing";
  return Object.values(row).some((cell) => cell.suppressed) ? "suppressed" : "visible";
}

/**
 * Controlled cell drilldown. Re-checks the run under the current viewer and publication, then
 * re-executes the pre-aggregation relation filtered to one cell; rows are never persisted.
 */
async function inspectRunRecords(
  ctx: DrilldownContext,
  run: KernelRunRecord,
  input: z.output<typeof inspectRecordsInput>,
  signal: AbortSignal,
): Promise<{ page: DrilldownPage; sensitivity: string[] }> {
  if (!ctx.viewer.capabilities.pii_drilldown) throw kernelErrors.pii();
  if (ctx.manifest.vintage !== run.publication_version)
    throw kernelErrors.stale(run.publication_version, ctx.manifest.vintage);
  const check = typeCheck({
    unit: run.unit,
    catalog: ctx.catalog,
    policy: ctx.policy,
    registry: ctx.registry,
    viewer: ctx.viewer,
    clock: run.clock,
    manifest: ctx.manifest,
    params: run.params,
    require_aggregated: true,
  });
  if (!check.ok)
    throw kernelErrors.forbidden("当前权限下该分析已无法通过治理校验", check.diagnostics);
  const checked = check.checked;
  const { lineage, pre } = assertDrillable(checked);
  const outputToGroup = new Map(Object.entries(lineage.output_to_group));

  const expectedDims = [...outputToGroup.keys()];
  const keys = Object.keys(input.cell_coordinates);
  const unknown = keys.filter((k) => !outputToGroup.has(k));
  const missing = expectedDims.filter((k) => !Object.hasOwn(input.cell_coordinates, k));
  if (unknown.length || missing.length)
    throw kernelErrors.validation(
      `单元格坐标须与分组维度完全一致（${expectedDims.join("、") || "整体"}）${unknown.length ? `；未知维度：${unknown.join("、")}` : ""}${missing.length ? `；缺少维度：${missing.join("、")}` : ""}`,
    );
  // The kernel's single drilldown projection: one predicate decides coordinates and columns.
  const readable = new Set(lineage.readable_columns);
  const blocked = keys.filter((k) => !readable.has(outputToGroup.get(k)!));
  if (blocked.length) throw kernelErrors.forbidden(`无权按维度「${blocked.join("、")}」定位明细`);
  const labels = checked.clock.points.map((p) => p.label);
  if (checked.clock.vectorized && input.clock_label === undefined)
    throw kernelErrors.validation(
      `该结果包含多个观察时点，须指定 clock_label（${labels.join("、")}）`,
    );
  if (input.clock_label !== undefined && !labels.includes(input.clock_label))
    throw kernelErrors.validation(`clock_label「${input.clock_label}」不在该结果的观察时点中`);
  const cell = cellMatches(run, input.cell_coordinates, input.clock_label);
  if (cell === "missing") throw kernelErrors.notFound("该单元格不在本次分析结果中");
  if (cell === "suppressed") throw unavailable("该单元格低于隐私保护阈值，已隐藏");
  if (cell !== "visible") throw unavailable("单元格坐标无法与结果列对齐，拒绝下钻");

  const columns: DrilldownColumn[] = Object.entries(pre.type.columns)
    .filter(([name]) => readable.has(name))
    .map(([key, c]) => ({ key, title: c.title, scalar: c.scalar }));
  if (!columns.length) throw unavailable("没有当前账号可查看的明细字段");

  const plan = compileGraph({ ...checked, output: pre }, randomBytes(32).toString("hex"));
  const params: Scalar[] = [...plan.main.params];
  const bind = (value: Scalar) => {
    params.push(value);
    return `$${params.length}`;
  };
  const scalars = new Map(Object.entries(pre.type.columns).map(([k, c]) => [k, c.scalar]));
  const where = keys.map((k) => {
    const preCol = outputToGroup.get(k)!;
    const value = Object.hasOwn(input.cell_coordinates, k)
      ? (input.cell_coordinates[k] ?? null)
      : null;
    if (
      Object.hasOwn(pre.type.columns, preCol) &&
      pre.type.columns[preCol]!.physical_type === "int64" &&
      typeof value === "number" &&
      !Number.isSafeInteger(value)
    )
      throw kernelErrors.validation(`维度「${k}」的整数坐标超出 JavaScript 安全精度，拒绝下钻`);
    const column = `d.${quoteIdent(preCol)}`;
    if (value === null) return `${column} IS NULL`;
    const temporal = scalars.get(preCol) === "date" || scalars.get(preCol) === "timestamp";
    return `${temporal ? `CAST(${column} AS VARCHAR)` : column} = ${bind(value)}`;
  });
  if (lineage.pre_clocked && checked.clock.vectorized && input.clock_label !== undefined)
    where.push(`d.${quoteIdent(CLOCK_LABEL)} = ${bind(input.clock_label)}`);
  if (input.sort_by && !readable.has(input.sort_by)) throw kernelErrors.validation("排序列不可读");
  if (input.sort_dir && !input.sort_by) throw kernelErrors.validation("请指定排序列");
  let searchClause = "";
  if (input.search) {
    const needle = bind(input.search);
    searchClause =
      " WHERE (" +
      columns
        .map((c) => `contains(lower(CAST(d.${quoteIdent(c.key)} AS VARCHAR)),lower(${needle}))`)
        .join(" OR ") +
      ")";
  }
  const cellFrom = `FROM (${plan.main.sql}) AS d${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  const projection = columns.map((c) => `d.${quoteIdent(c.key)}`).join(", ");
  const order = [
    ...(input.sort_by
      ? [`d.${quoteIdent(input.sort_by)} ${input.sort_dir ?? "asc"} NULLS LAST`]
      : []),
    ...columns.map((c) => `d.${quoteIdent(c.key)} ASC NULLS LAST`),
  ].join(",");
  const guard = lineage.k_guard;
  const conn = await ctx.instance.connect();
  const interrupt = () => conn.interrupt();
  let total: number;
  let rows: Record<string, Scalar>[];
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", interrupt, { once: true });
    const mismatches =
      ctx.catalog.verified_vintage === ctx.manifest.vintage
        ? []
        : await verifyScannedSources(conn, checked);
    if (mismatches.length)
      throw kernelErrors.forbidden("数据表物理存储类型与目录声明不一致，拒绝下钻", mismatches);
    const page = await conn.runAndReadAll(
      `WITH cell_rows AS MATERIALIZED (SELECT d.* ${cellFrom}),
 cell_stats AS (${guard ? `SELECT count(DISTINCT ${quoteIdent(guard.key)}) AS support FROM cell_rows` : "SELECT 0 AS support"}),
 matched AS (SELECT d.* FROM cell_rows d${searchClause}),
 stats AS (SELECT (SELECT support FROM cell_stats) AS support, count(*) AS total FROM matched),
 page AS (SELECT ${projection},row_number() OVER(ORDER BY ${order}) AS __pa_position FROM matched d ORDER BY __pa_position LIMIT ${input.limit} OFFSET ${input.offset})
 SELECT stats.total AS __pa_total,stats.support AS __pa_support,page.* FROM stats LEFT JOIN page ON true ORDER BY page.__pa_position`,
      params,
    );
    const result = page.getRowObjectsJson();
    total = Number(coerceSafeScalar(result[0]?.__pa_total, "number") ?? 0);
    if (guard && Number(result[0]?.__pa_support) < guard.k)
      throw unavailable("该单元格低于隐私保护阈值，已隐藏");
    rows = result
      .filter((row) => row.__pa_position != null)
      .map((row) =>
        Object.fromEntries(columns.map((c) => [c.key, coerceSafeScalar(row[c.key], c.scalar)])),
      );
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof UnsafeIntegerError) throw kernelErrors.validation(error.message);
    throw error;
  } finally {
    signal.removeEventListener("abort", interrupt);
    conn.closeSync();
  }
  return {
    sensitivity: [
      ...new Set(
        columns.flatMap((c) =>
          Object.hasOwn(pre.type.columns, c.key) ? pre.type.columns[c.key]!.sensitivity : [],
        ),
      ),
    ],
    page: {
      run_id: run.id,
      title: run.payload.title,
      total_matched: total,
      offset: input.offset,
      limit: input.limit,
      has_more: input.offset + rows.length < total,
      publication_version: run.publication_version,
      columns,
      rows,
    },
  };
}

export class DrilldownService {
  private readonly store: KernelStore;
  private readonly units: UnitRepository;
  private readonly audit: AuditService;
  private readonly views: ViewService;
  private readonly instance: DuckDBInstance;
  private readonly gate: ExecutionGate;
  constructor(
    store: KernelStore,
    units: UnitRepository,
    audit: AuditService,
    views: ViewService,
    instance: DuckDBInstance,
    gate: ExecutionGate,
  ) {
    this.store = store;
    this.units = units;
    this.audit = audit;
    this.views = views;
    this.instance = instance;
    this.gate = gate;
  }
  async inspectRecords(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<DrilldownPage> {
    const entry = { action: "inspect_records", run_id: runIdOf(rawInput) };
    return this.audit.audited(principal, envelope, entry, async () => {
      const parsed = inspectRecordsInput.safeParse(rawInput);
      if (!parsed.success)
        throw kernelErrors.validation(
          parsed.error.issues.map((i) => `${i.path.join(".") || "输入"}：${i.message}`).join("；"),
        );
      const run = this.store.getRun(principal, parsed.data.run_id);
      const scopedPrincipal = narrowPrincipal(principal, savedOrgFilters(run.governance));
      const ctx = await this.units.context(scopedPrincipal);
      const drill: DrilldownContext = {
        viewer: ctx.viewer,
        catalog: ctx.pkg.catalog,
        policy: ctx.policy,
        manifest: ctx.pkg.manifest,
        registry: run.governance?.artifact_id
          ? this.units.resolverForArtifact(
              scopedPrincipal,
              this.views.requireArtifact(scopedPrincipal, run.governance.artifact_id),
              ctx.pkg.units,
            )
          : ctx.registry,
        instance: this.instance,
      };
      const { page, sensitivity } = await this.gate.run(envelope, (signal) =>
        inspectRunRecords(drill, run, parsed.data, signal),
      );
      return {
        value: page,
        audit: {
          unit_id: run.unit.id,
          unit_version: run.unit.version,
          publication_version: run.publication_version,
          sensitivity_tags: sensitivity,
          row_count: page.rows.length,
        },
      };
    });
  }
}
