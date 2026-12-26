import { randomBytes } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  checkDrillPlan,
  measureColumns,
  own,
  CLOCK_LABEL,
  coerceSafeScalar,
  compileDrilldown,
  orderColumnSql,
  quoteIdent,
  type Scalar,
  UnsafeIntegerError,
  verifyScannedSources,
} from "@pa/kernel";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { viewLogic } from "../protocol/artifacts.ts";
import type { AuditRequest } from "../protocol/audit.ts";
import type { DrilldownColumn, DrilldownPage } from "../protocol/drilldown.ts";
import { type AuditService, requestedId } from "./audit_service.ts";
import { frozenClock } from "./views.ts";
import type { OpenCard, CardAccess } from "./card_access.ts";
import { type KernelRequestError, kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";

export const DRILLDOWN_DEFAULT_LIMIT = 25;
export const DRILLDOWN_MAX_LIMIT = 100;

export const inspectRecordsInput = z.strictObject({
  run_id: z.string().min(1).max(200),
  search: z.string().trim().max(200).optional(),
  sort_by: z.string().min(1).max(200).optional(),
  sort_dir: z.enum(["asc", "desc"]).optional(),
  measure: z.string().regex(/^[a-z][a-z0-9_]*$/),
  row: z.union([z.number().int().min(0), z.literal("overall")]),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(DRILLDOWN_MAX_LIMIT).default(DRILLDOWN_DEFAULT_LIMIT),
});
export type InspectRecordsInput = z.input<typeof inspectRecordsInput>;

function unavailable(message: string): KernelRequestError {
  return kernelErrors.forbidden(`该单元格不支持明细下钻：${message}`);
}

type Address = z.output<typeof inspectRecordsInput>;

function resolveCell(card: OpenCard, { row, measure }: Address) {
  const { checked, overallChecked, payload } = card;
  const scope: DrilldownPage["scope"] = row === "overall" ? "overall" : "cell";
  const target = row === "overall" ? payload.overall_row : payload.rows[row];
  if (!target) throw kernelErrors.notFound("该单元格不在本次分析结果中");
  const column = payload.columns.find((c) => c.key === measure && c.role === "measure");
  const cell = own(target, measure);
  if (!column || !cell || cell.suppressed || cell.value == null)
    throw unavailable("该数值不可见或为空");
  const graph = row === "overall" ? overallChecked : checked;
  const lineage = graph && own(graph.output.type.columns, measure)?.drill_source;
  if (!graph || !lineage) throw unavailable("无法确定该指标的构成记录");

  const agg = graph.nodes.find((c) => c.node.id === lineage.agg_node_id);
  const timed = agg?.input_types[0]?.clocked && graph.clock.vectorized;
  const clock = timed ? target[CLOCK_LABEL] : undefined;
  if (timed && (clock?.suppressed || typeof clock?.value !== "string"))
    throw unavailable("观察时点不可见");
  const clock_label = typeof clock?.value === "string" ? clock.value : undefined;
  const coordinates = lineage.group_bindings.map(({ output_key: key }) => {
    const coord = own(target, key);
    if (!coord || coord.suppressed) throw unavailable("分组字段不可见");
    return {
      key,
      title:
        payload.columns.find((c) => c.key === key)?.title ??
        graph.output.type.columns[key]?.title ??
        key,
      value: coord.value,
    };
  });
  return { graph, lineage, coordinates, clock_label, scope, measure_title: column.title };
}

async function inspectRunRecords(
  instance: DuckDBInstance,
  card: OpenCard,
  target: ReturnType<typeof resolveCell>,
  input: Address,
  signal: AbortSignal,
  onDataRead?: (sources: readonly string[]) => void,
): Promise<{ page: DrilldownPage; accessed_sources: string[] }> {
  const { ctx, live, run } = card;
  const { graph, lineage, clock_label, scope, measure_title } = target;
  const { catalog, manifest } = ctx.pkg;
  const check = checkDrillPlan(
    {
      unit: graph.unit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: live.access.drilldownViewerForClauses(run.viewer.org_clauses),
      clock: frozenClock(run.clock, run.values.meta.clock_points),
      manifest,
      params: graph.params,
      group_by: graph.group_by,
      require_aggregated: true,
    },
    lineage.agg_node_id,
    lineage.measure_key,
  );
  if (!check.ok)
    throw kernelErrors.forbidden("当前权限下该分析已无法通过治理校验", check.diagnostics);
  const checked = check.checked;
  const { pre } = checked;
  const readable = new Set(checked.readable_columns);
  if (lineage.group_bindings.some((b) => !readable.has(b.group_key)))
    throw unavailable("分组字段不可读");
  if (clock_label && !checked.clock.points.some((p) => p.label === clock_label))
    throw unavailable("观察时点不匹配");
  // The codes of a department come after everything else where its name is there to read.
  const codes = new Set(
    checked.nodes.flatMap(({ scan }) => {
      const org = scan?.source.org_scope;
      return org?.dept_label_column && readable.has(org.dept_label_column)
        ? [org.dept_id_column, org.dept_path_column]
        : [];
    }),
  );
  const related = new Set(measureColumns(checked.measure));
  const priority = (key: string) => {
    const col = pre.type.columns[key]!;
    if (codes.has(key)) return 3;
    if (
      !col.identity &&
      col.origins?.some((ref) => {
        const sourcePolicy = own(ctx.policy.sources, ref.source);
        return !!sourcePolicy && own(sourcePolicy.columns, ref.column)?.pii === true;
      })
    )
      return 0;
    return related.has(key) || col.identity?.subject ? 1 : 2;
  };
  const columns: DrilldownColumn[] = Object.entries(pre.type.columns)
    .filter(([name]) => readable.has(name))
    .map(([key, c]) => ({ key, title: c.title, scalar: c.scalar }))
    .toSorted((a, b) => priority(a.key) - priority(b.key));
  if (!columns.length) throw unavailable("没有当前账号可查看的明细字段");

  const coordinates = Object.fromEntries(
    lineage.group_bindings.map(({ group_key: preCol, output_key: k }, i) => {
      const value = target.coordinates[i]!.value;
      const wide = pre.type.columns[preCol]?.physical_type === "int64";
      if (wide && typeof value === "number" && !Number.isSafeInteger(value))
        throw kernelErrors.validation(`维度「${k}」的整数坐标超出 JavaScript 安全精度，拒绝下钻`);
      return [preCol, value];
    }),
  );
  const cellSql = compileDrilldown(
    checked,
    { coordinates, clock_label },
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
  let total_records: number;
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
 stats AS (SELECT (SELECT suppressed FROM cell_gate) AS suppressed, (SELECT count(*) FROM cell_rows) AS records,count(*) AS total FROM matched),
 page AS (SELECT ${projection},row_number() OVER(ORDER BY ${order}) AS __pa_position FROM matched d ORDER BY __pa_position LIMIT ${input.limit} OFFSET ${input.offset})
 SELECT stats.records AS __pa_records,stats.total AS __pa_total,stats.suppressed AS __pa_suppressed,page.* FROM stats LEFT JOIN page ON true ORDER BY page.__pa_position`,
      params,
    );
    const result = page.getRowObjectsJson();
    total_records = Number(coerceSafeScalar(result[0]?.__pa_records, "number") ?? 0);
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
      measure: input.measure,
      measure_title,
      scope,
      kind: lineage.kind,
      coordinates: target.coordinates,
      ...(clock_label && { clock_label }),
      unique_entity: checked.unique_entity,
      total_records,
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
      const { run_id, measure, row, offset, limit, search } = parsed.data;
      const view = this.cards.requestOf(principal, run_id).view;
      const baseRequest: AuditRequest = {
        kind: "records",
        view,
        measure,
        scope: row === "overall" ? "overall" : "cell",
        cell_coordinates: {},
        offset,
        limit,
        searched: !!search,
      };
      this.audit.probing(envelope, baseRequest);
      const card = await this.cards.open(principal, run_id);
      if (card.stale) throw kernelErrors.stale();
      const { run } = card;
      if (
        row === "overall" &&
        !card.overallChecked &&
        !card.live.access.drilldownSourceIds().length
      )
        throw kernelErrors.pii();
      const target = resolveCell(card, parsed.data);
      const { clock_label, scope } = target;
      const request: AuditRequest = {
        ...baseRequest,
        scope,
        cell_coordinates: Object.fromEntries(target.coordinates.map((c) => [c.key, c.value])),
        ...(clock_label !== undefined && { clock_label }),
      };
      this.audit.probing(envelope, request);
      if (!card.live.canDrilldownLineage(target.graph, target.lineage)) throw kernelErrors.pii();
      const { page, accessed_sources } = await this.gate.run(envelope, (signal) =>
        inspectRunRecords(this.instance, card, target, parsed.data, signal, (sources) =>
          this.audit.recordAccessedSources(envelope, sources),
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
