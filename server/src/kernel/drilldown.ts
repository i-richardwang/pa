import { randomBytes } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  CLOCK_LABEL,
  compileGraph,
  nodeInputs,
  primaryInput,
  quoteIdent,
  typeCheck,
  type AggregateNode,
  type Catalog,
  type CheckedGraph,
  type CheckedNode,
  type PublicationManifest,
  type Scalar,
  type ScalarType,
  type SourceRole,
  type UnitResolver,
  type ViewerContext,
} from "@pa/kernel";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import { kernelErrors, KernelRequestError } from "./errors.ts";
import type { KernelRunRecord, KernelStore } from "./store.ts";

export const DRILLDOWN_DEFAULT_LIMIT = 25;
export const DRILLDOWN_MAX_LIMIT = 100;

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const inspectRecordsInput = z.strictObject({
  run_id: z.string().min(1).max(200),
  cell_coordinates: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), scalar),
  clock_label: z.string().min(1).max(40).optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(DRILLDOWN_MAX_LIMIT).default(DRILLDOWN_DEFAULT_LIMIT),
});
export type InspectRecordsInput = z.input<typeof inspectRecordsInput>;

export interface DrilldownColumn {
  key: string;
  title: string;
  scalar: ScalarType;
}

export interface DrilldownPage {
  run_id: string;
  title: string;
  total_matched: number;
  offset: number;
  limit: number;
  has_more: boolean;
  publication_version: string;
  columns: DrilldownColumn[];
  rows: Record<string, Scalar>[];
}

export interface DrilldownContext {
  principal: Principal;
  viewer: ViewerContext;
  store: KernelStore;
  catalog: Catalog;
  manifest: PublicationManifest;
  registry: UnitResolver;
  instance: DuckDBInstance;
}

const DRILLABLE_ROLES = new Set<SourceRole>(["entity_state", "entity_event", "process_event"]);

function unavailable(message: string): KernelRequestError {
  return kernelErrors.forbidden(`该单元格不支持明细下钻：${message}`);
}

/** Output aggregation, the entity-grain relation feeding it, and output-to-group column mapping. */
function drillTarget(checked: CheckedGraph): {
  aggregate: AggregateNode;
  input: CheckedNode;
  outputToGroup: Map<string, string>;
} {
  const byId = new Map(checked.nodes.map((c) => [c.node.id, c]));
  const step = (c: CheckedNode): CheckedNode | undefined => {
    const next = c.alias_of ?? primaryInput(c.node);
    return next === undefined ? undefined : byId.get(next);
  };
  const selectChain: Extract<CheckedNode["node"], { op: "select" }>[] = [];
  let cursor: CheckedNode | undefined = checked.output;
  while (cursor && (cursor.alias_of || cursor.node.op !== "aggregate")) {
    if (!cursor.alias_of) {
      const op = cursor.node.op;
      if (op === "select") selectChain.push(cursor.node);
      else if (op !== "derive" && op !== "sort_limit")
        throw unavailable("聚合后又经过筛选、关联、窗口、合并或插件变换，无法定位单一明细来源");
    }
    cursor = step(cursor);
  }
  if (cursor?.node.op !== "aggregate") throw unavailable("结果不是聚合指标，没有可展开的单元格");
  const aggregate = cursor.node;
  const outputToGroup = new Map<string, string>();
  for (const col of aggregate.group_by) {
    let outName: string | undefined = col;
    for (let i = selectChain.length - 1; i >= 0 && outName !== undefined; i--) {
      const sel = selectChain[i]!;
      const item = sel.columns.find((c) => c.column === outName);
      outName = item ? (item.as ?? item.column) : undefined;
    }
    if (outName === undefined)
      throw unavailable("汇总后的 select 移除了分组维度，无法唯一定位单元格");
    outputToGroup.set(outName, col);
  }
  const input = byId.get(aggregate.input);
  if (!input) throw unavailable("找不到汇总前的明细关系");
  let scan: CheckedNode | undefined = input;
  while (scan && !scan.scan) {
    const op = scan.node.op;
    if (!scan.alias_of && op === "aggregate")
      throw unavailable("汇总前的关系已是聚合结果，不是逐人明细");
    if (op === "union" || op === "transform_plugin")
      throw unavailable("汇总前的关系经过合并或插件变换，无法定位单一明细来源");
    scan = step(scan);
  }
  const role = scan?.scan?.source.role;
  if (!role || !DRILLABLE_ROLES.has(role))
    throw unavailable("主分支不是实体粒度的状态、事件或流程数据");
  return { aggregate, input, outputToGroup };
}

function ancestors(checked: CheckedGraph, id: string): CheckedNode[] {
  const byId = new Map(checked.nodes.map((c) => [c.node.id, c]));
  const seen = new Map<string, CheckedNode>();
  const visit = (nodeId: string) => {
    const c = byId.get(nodeId);
    if (!c || seen.has(nodeId)) return;
    seen.set(nodeId, c);
    if (c.alias_of) visit(c.alias_of);
    for (const input of nodeInputs(c.node)) visit(input);
  };
  visit(id);
  return [...seen.values()];
}

function assertDrillable(checked: CheckedGraph): {
  aggregate: AggregateNode;
  input: CheckedNode;
  outputToGroup: Map<string, string>;
} {
  if (checked.nodes.some((c) => c.scan?.source.privacy_tier === "strict_anonymous"))
    throw unavailable("分析引用了强匿名数据源，禁止定位到个体");
  const target = drillTarget(checked);
  if (ancestors(checked, target.input.node.id).some((c) => c.node.op === "transform_plugin"))
    throw unavailable("汇总前的关系经过插件变换");
  return target;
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

function coerce(value: unknown): Scalar {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  return String(value);
}

/**
 * Controlled cell drilldown. Re-checks the run under the current viewer and publication, then
 * re-executes the pre-aggregation relation filtered to one cell; rows are never persisted.
 */
export async function inspectRunRecords(
  ctx: DrilldownContext,
  rawInput: unknown,
): Promise<{ page: DrilldownPage; run: KernelRunRecord; sensitivity: string[] }> {
  const parsed = inspectRecordsInput.safeParse(rawInput);
  if (!parsed.success)
    throw kernelErrors.validation(
      parsed.error.issues.map((i) => `${i.path.join(".") || "输入"}：${i.message}`).join("；"),
    );
  const input = parsed.data;
  const run = ctx.store.getRun(ctx.principal, input.run_id);
  if (!ctx.viewer.capabilities.pii_drilldown) throw kernelErrors.pii();
  if (ctx.manifest.vintage !== run.publication_version)
    throw kernelErrors.stale(run.publication_version, ctx.manifest.vintage);
  const check = typeCheck({
    unit: run.unit,
    catalog: ctx.catalog,
    registry: ctx.registry,
    viewer: ctx.viewer,
    clock: run.clock,
    manifest: ctx.manifest,
    params: run.params,
  });
  if (!check.ok)
    throw kernelErrors.forbidden("当前权限下该分析已无法通过治理校验", check.diagnostics);
  const checked = check.checked;
  const { input: pre, outputToGroup } = assertDrillable(checked);

  const expectedDims = [...outputToGroup.keys()];
  const keys = Object.keys(input.cell_coordinates);
  const unknown = keys.filter((k) => !outputToGroup.has(k));
  const missing = expectedDims.filter((k) => !Object.hasOwn(input.cell_coordinates, k));
  if (unknown.length || missing.length)
    throw kernelErrors.validation(
      `单元格坐标须与分组维度完全一致（${expectedDims.join("、") || "整体"}）${unknown.length ? `；未知维度：${unknown.join("、")}` : ""}${missing.length ? `；缺少维度：${missing.join("、")}` : ""}`,
    );
  const granted = new Set(ctx.viewer.capabilities.sensitivities);
  const authorized = (name: string) => {
    const c = pre.type.columns[name];
    return (
      !!c &&
      c.identity?.class !== "join_only_pseudonym" &&
      c.identity?.class !== "anonymous_key" &&
      c.sensitivity.every((t) => granted.has(t))
    );
  };
  const blocked = keys.filter((k) => !authorized(outputToGroup.get(k)!));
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
  if (cell === "suppressed") throw unavailable("该单元格低于匿名保护阈值，已隐藏");
  if (cell !== "visible") throw unavailable("单元格坐标无法与结果列对齐，拒绝下钻");

  const columns: DrilldownColumn[] = Object.entries(pre.type.columns)
    .filter(([name]) => !name.startsWith("__") && authorized(name))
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
    const value = input.cell_coordinates[k] ?? null;
    const column = `d.${quoteIdent(preCol)}`;
    if (value === null) return `${column} IS NULL`;
    const temporal = scalars.get(preCol) === "date" || scalars.get(preCol) === "timestamp";
    return `${temporal ? `CAST(${column} AS VARCHAR)` : column} = ${bind(value)}`;
  });
  if (checked.clock.vectorized && input.clock_label !== undefined)
    where.push(`d.${quoteIdent(CLOCK_LABEL)} = ${bind(input.clock_label)}`);
  const from = `FROM (${plan.main.sql}) AS d${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  const projection = columns.map((c) => `d.${quoteIdent(c.key)}`).join(", ");
  const order = columns.map((_, i) => `${i + 1} ASC NULLS LAST`).join(", ");
  const conn = await ctx.instance.connect();
  let total: number;
  let rows: Record<string, Scalar>[];
  try {
    const counted = await conn.runAndReadAll(`SELECT count(*) AS n ${from}`, params);
    total = Number(coerce(counted.getRowObjectsJson()[0]?.n) ?? 0);
    const page = await conn.runAndReadAll(
      `SELECT ${projection} ${from} ORDER BY ${order} LIMIT ${input.limit} OFFSET ${input.offset}`,
      params,
    );
    rows = page
      .getRowObjectsJson()
      .map((row) => Object.fromEntries(columns.map((c) => [c.key, coerce(row[c.key])])));
  } finally {
    conn.closeSync();
  }
  return {
    run,
    sensitivity: [...new Set(columns.flatMap((c) => pre.type.columns[c.key]?.sensitivity ?? []))],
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
