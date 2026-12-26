import { randomBytes } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type CheckedGraph,
  type CheckedNode,
  CLOCK_LABEL,
  coerceSafeScalar,
  compileDrilldown,
  type DrillLineage,
  orderColumnSql,
  quoteIdent,
  type Scalar,
  ScalarSchema,
  typeCheckDrilldown,
  UnsafeIntegerError,
  verifyScannedSources,
} from "@pa/kernel";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { viewLogic } from "../protocol/artifacts.ts";
import type { AuditRequest } from "../protocol/audit.ts";
import type { DrilldownColumn, DrilldownPage } from "../protocol/drilldown.ts";
import { type AuditService, requestedId } from "./audit_service.ts";
import type { CardAccess } from "./card_access.ts";
import { KernelRequestError, kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import type { KernelRunRecord } from "./records.ts";
import type { RequestContext } from "./request_context.ts";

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
  const keys = new Set(run.values.columns.map((c) => c.key));
  const wanted: Record<string, Scalar> = { ...coordinates };
  if (clockLabel !== undefined && keys.has(CLOCK_LABEL)) wanted[CLOCK_LABEL] = clockLabel;
  if (!Object.keys(wanted).every((k) => keys.has(k))) return "unknown";
  const row = run.values.rows.find((r) =>
    Object.entries(wanted).every(([k, v]) => (r[k]?.value ?? null) === v),
  );
  if (!row) return "missing";
  return Object.values(row).some((cell) => cell.suppressed) ? "suppressed" : "visible";
}

/**
 * Re-executes the pre-aggregation relation of an authorized run filtered to one cell, as a viewer
 * who may read real names; rows are never persisted.
 */
async function inspectRunRecords(
  instance: DuckDBInstance,
  ctx: RequestContext,
  run: KernelRunRecord,
  input: z.output<typeof inspectRecordsInput>,
  signal: AbortSignal,
  onDataRead?: (sources: readonly string[]) => void,
): Promise<{ page: DrilldownPage; accessed_sources: string[] }> {
  const { catalog, manifest } = ctx.pkg;
  const check = typeCheckDrilldown({
    unit: run.unit,
    catalog,
    policy: ctx.policy,
    registry: ctx.registry,
    viewer: ctx.drilldownFor(run.view_spec),
    clock: run.clock,
    manifest,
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

  // The codes of a department come after everything else where its name is there to read.
  const codes = new Set(
    checked.nodes.flatMap(({ scan }) => {
      const org = scan?.source.org_scope;
      return org?.dept_label_column && readable.has(org.dept_label_column)
        ? [org.dept_id_column, org.dept_path_column]
        : [];
    }),
  );
  const columns: DrilldownColumn[] = Object.entries(pre.type.columns)
    .filter(([name]) => readable.has(name))
    .map(([key, c]) => ({ key, title: c.title, scalar: c.scalar }))
    .toSorted((a, b) => Number(codes.has(a.key)) - Number(codes.has(b.key)));
  if (!columns.length) throw unavailable("没有当前账号可查看的明细字段");

  const coordinates = Object.fromEntries(
    [...outputToGroup].map(([k, preCol]) => {
      const value = input.cell_coordinates[k] ?? null;
      const wide = pre.type.columns[preCol]?.physical_type === "int64";
      if (wide && typeof value === "number" && !Number.isSafeInteger(value))
        throw kernelErrors.validation(`维度「${k}」的整数坐标超出 JavaScript 安全精度，拒绝下钻`);
      return [preCol, value];
    }),
  );
  const cellSql = compileDrilldown(
    checked,
    lineage,
    { coordinates, ...(checked.clock.vectorized && { clock_label: input.clock_label }) },
    randomBytes(32).toString("hex"),
  );
  const params: Scalar[] = [...cellSql.params];
  const bind = (value: Scalar) => {
    params.push(value);
    return `$${params.length}`;
  };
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
  const projection = columns.map((c) => `d.${quoteIdent(c.key)}`).join(", ");
  // Records sort as results do: a column with declared values follows their order.
  const by = (key: string, direction: "asc" | "desc") =>
    orderColumnSql(`d.${quoteIdent(key)}`, pre.type.columns[key], direction, bind);
  const order = [
    ...(input.sort_by ? [by(input.sort_by, input.sort_dir ?? "asc")] : []),
    ...columns.map((c) => by(c.key, "asc")),
  ].join(",");
  const conn = await instance.connect();
  const interrupt = () => conn.interrupt();
  let total: number;
  let rows: Record<string, Scalar>[];
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", interrupt, { once: true });
    const mismatches =
      catalog.verified_vintage === manifest.vintage
        ? []
        : await verifyScannedSources(conn, checked);
    if (mismatches.length)
      throw kernelErrors.forbidden("数据表物理存储类型与目录声明不一致，拒绝下钻", mismatches);
    signal.throwIfAborted();
    onDataRead?.(Object.keys(checked.accessed_sources).sort());
    const page = await conn.runAndReadAll(
      `${cellSql.sql}, matched AS (SELECT d.* FROM cell_rows d${searchClause}),
 stats AS (SELECT (SELECT suppressed FROM cell_gate) AS suppressed, count(*) AS total FROM matched),
 page AS (SELECT ${projection},row_number() OVER(ORDER BY ${order}) AS __pa_position FROM matched d ORDER BY __pa_position LIMIT ${input.limit} OFFSET ${input.offset})
 SELECT stats.total AS __pa_total,stats.suppressed AS __pa_suppressed,page.* FROM stats LEFT JOIN page ON true ORDER BY page.__pa_position`,
      params,
    );
    const result = page.getRowObjectsJson();
    total = Number(coerceSafeScalar(result[0]?.__pa_total, "number") ?? 0);
    if (result[0]?.__pa_suppressed !== false) throw unavailable("该单元格低于隐私保护阈值，已隐藏");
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
    accessed_sources: Object.keys(checked.accessed_sources).sort(),
    page: {
      run_id: run.id,
      title: run.view_spec.title,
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
  private readonly cards: CardAccess;
  private readonly audit: AuditService;
  private readonly instance: DuckDBInstance;
  private readonly gate: ExecutionGate;
  constructor(
    cards: CardAccess,
    audit: AuditService,
    instance: DuckDBInstance,
    gate: ExecutionGate,
  ) {
    this.cards = cards;
    this.audit = audit;
    this.instance = instance;
    this.gate = gate;
  }

  /** Entity records behind one visible cell of the caller's card, on the live publication only. */
  async inspectRecords(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<DrilldownPage> {
    const entry = { action: "inspect_records", run_id: requestedId(rawInput, "run_id") };
    return this.audit.audited(principal, envelope, entry, async () => {
      const parsed = inspectRecordsInput.safeParse(rawInput);
      if (!parsed.success)
        throw kernelErrors.validation(
          parsed.error.issues.map((i) => `${i.path.join(".") || "输入"}：${i.message}`).join("；"),
        );
      const { run_id, cell_coordinates, clock_label, offset, limit, search } = parsed.data;
      const request: AuditRequest = {
        kind: "records",
        view: this.cards.requestOf(principal, run_id).view,
        cell_coordinates,
        ...(clock_label !== undefined && { clock_label }),
        offset,
        limit,
        searched: !!search,
      };
      this.audit.probing(envelope, request);
      const { run, ctx, live, checked, stale, payload } = await this.cards.open(principal, run_id);
      if (!live.canDrilldownGraph(checked)) {
        if (canDrilldown(checked) || !live.access.drilldownSourceIds().length)
          throw kernelErrors.pii();
      }
      if (stale) throw kernelErrors.stale();
      const { page, accessed_sources } = await this.gate.run(envelope, (signal) =>
        inspectRunRecords(
          this.instance,
          ctx,
          { ...run, values: { ...run.values, rows: payload.rows } },
          parsed.data,
          signal,
          (sources) => this.audit.recordAccessedSources(envelope, sources),
        ),
      );
      return {
        value: page,
        audit: {
          ...viewLogic(run.view_spec),
          publication_version: run.publication_version,
          accessed_sources,
          row_count: page.rows.length,
          request,
        },
      };
    });
  }
}
