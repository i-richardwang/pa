import {
  defaultPresentation,
  queryOverrides,
  normalizeChannelPool,
  reconcilePresentation,
  type chartType,
  name,
  presentation,
  queryHistoryListQuery,
  queryRunListItemDto,
  type QueryRunSource,
  type Presentation,
  type RecordsPage,
  semanticQuery,
  type SemanticQuery,
} from "@pa/semantic";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resultPresentation } from "./result_presentation.ts";
import { z } from "zod";
import { authorizeCatalog, type Principal } from "../engine/access_control.ts";
import {
  NotFoundError,
  ValidationError,
  QueryTimeoutError,
  LimitExceededError,
} from "../engine/errors.ts";
import { executeQuery, streamExportCsv } from "../engine/query_executor.ts";
import { projectRecords, projectionSchema } from "../engine/record_projection.ts";
import { boundSnapshot, type DuckDbEngine } from "../engine/snapshot_manager.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { describeError } from "./contracts.ts";
import { queryUsageSubject, type createUsageService } from "./usage_service.ts";
import type { Reports } from "./report_service.ts";
import type { Boards } from "./board_service.ts";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const chartSearchLabels: Record<z.infer<typeof chartType>, string> = {
  table: "表格",
  kpi: "指标卡",
  line: "折线图",
  bar: "柱状图",
  pie: "饼图",
};
const sourceSearchLabels: Record<QueryRunSource, string> = {
  explore: "探索",
  mcp: "mcp",
  report: "报告",
  board: "看板",
};
const runRetentionDays: Record<QueryRunSource, number> = {
  explore: 90,
  mcp: 90,
  report: 7,
  board: 7,
};
type RunRow = {
  id: string;
  query_ir_json: string;
  metadata_json: string;
  created_at: string;
  expires_at: string;
  source: QueryRunSource;
  title: string | null;
};
function runDocument(row: RunRow) {
  const metadata = queryRunListItemDto.shape.metadata.parse(JSON.parse(row.metadata_json));
  return {
    run_id: row.id,
    query: semanticQuery.parse(JSON.parse(row.query_ir_json)),
    metadata,
    presentation: metadata.presentation,
    created_at: row.created_at,
    expires_at: row.expires_at,
    source: row.source,
    title: row.title,
  };
}
export function effectiveQuery(query: SemanticQuery, input: z.input<typeof queryOverrides> = {}) {
  const { time_override, org_filter } = queryOverrides.parse(input);
  const pinned = query.columns.some((c) => c.kind === "metric" && c.time);
  const inherited = query.columns.some(
    (c) => c.kind === "percent_of_total" || (c.kind === "metric" && !c.time),
  );
  const { org_filter: savedOrg, ...base } = query;
  const selection =
    org_filter === undefined
      ? savedOrg
      : Array.isArray(org_filter)
        ? { organizations: org_filter }
        : org_filter;
  const effective = {
    ...base,
    time: time_override && inherited ? time_override : query.time,
    ...(selection && (selection.organizations?.length || selection.department_ids?.length)
      ? { org_filter: selection }
      : {}),
  };
  return {
    query: effective,
    changed:
      !isDeepStrictEqual(query.time, effective.time) ||
      !isDeepStrictEqual(savedOrg, effective.org_filter),
    time_override_status: !time_override
      ? ("none" as const)
      : !inherited
        ? ("ignored" as const)
        : pinned
          ? ("partial" as const)
          : ("applied" as const),
  };
}
export function createRunStore(
  db: SqliteDatabase,
  engine: DuckDbEngine,
  baseUrl: string,
  usage: ReturnType<typeof createUsageService>,
) {
  function prune() {
    db.prepare("DELETE FROM query_run WHERE expires_at<=?").run(new Date().toISOString());
  }
  function getQueryRun(p: Principal, id: string) {
    const row = db
      .prepare("SELECT * FROM query_run WHERE id=? AND user_id=? AND expires_at>?")
      .get(id, p.userId, new Date().toISOString()) as RunRow | undefined;
    if (!row) throw new NotFoundError("Run unavailable");
    return runDocument(row);
  }
  async function runQuery(
    p: Principal,
    input: SemanticQuery,
    view?: Presentation,
    options?: {
      source?: QueryRunSource;
      title?: string;
      reconcileChannels?: boolean;
      workbenchSessionId?: string;
      signal?: AbortSignal;
    },
  ) {
    const source = options?.source ?? "explore";
    const start = performance.now();
    try {
      const query = semanticQuery.parse(input),
        requested = presentation.parse(
          view ??
            defaultPresentation(query, authorizeCatalog(engine.catalog, p), {
              as_of_month: engine.snapshot.asOfMonth,
            }),
        ),
        result = await executeQuery(engine, p, query);
      const savedView = options?.reconcileChannels
        ? reconcilePresentation(requested, normalizeChannelPool(result, requested.type, "all"), {
            includeTotals: query.summary === "grand_total",
          })
        : requested;
      const display = resultPresentation(result, savedView, !!query.summary);
      options?.signal?.throwIfAborted();
      const run_id = randomUUID();
      prune();
      const metadata = {
        presentation: savedView,
        snapshot_fingerprint: result.metadata.snapshot_fingerprint,
        row_count: result.rows.length,
        export_row_count: result.rows.length + result.summary_rows.length,
        as_of_month: result.metadata.as_of_month,
        duration_ms: Math.round(performance.now() - start),
      };
      db.prepare(
        "INSERT INTO query_run(id,user_id,query_ir_json,metadata_json,expires_at,source,title,workbench_session_id) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        run_id,
        p.userId,
        JSON.stringify(query),
        JSON.stringify(metadata),
        new Date(Date.now() + runRetentionDays[source] * 86400000).toISOString(),
        source,
        options?.title ?? result.structure_title,
        options?.workbenchSessionId ?? null,
      );
      usage.log(p, "run_query", "ok", performance.now() - start, {
        subject: queryUsageSubject(query),
        row_count: metadata.row_count,
        truncated: false,
      });
      return {
        run_id,
        query,
        ...display,
        structure_title: result.structure_title,
        result,
        explore_url: `${baseUrl}/explore?from_run=${run_id}`,
      };
    } catch (e) {
      if (options?.signal?.aborted) throw e;
      const { error } = describeError(e);
      usage.log(p, "run_query", "error", performance.now() - start, {
        error_code: error.code,
        truncated: e instanceof LimitExceededError,
      });
      throw e;
    }
  }
  return {
    runQuery,
    getQueryRun,
    listQueryRuns(p: Principal, input: unknown = {}) {
      const {
        days,
        limit,
        offset,
        from,
        to,
        search = "",
        sources = ["explore", "mcp"],
      } = queryHistoryListQuery.parse(input);
      prune();
      const needle = search.trim().toLowerCase();
      const matchedCharts = needle
        ? Object.entries(chartSearchLabels)
            .filter(([, label]) => label.toLowerCase().includes(needle))
            .map(([key]) => key)
        : [];
      const matchedSources = needle
        ? Object.entries(sourceSearchLabels)
            .filter(([, label]) => label.toLowerCase().includes(needle))
            .map(([key]) => key)
        : [];
      // 每个工作台会话保留最新运行和创建过导出票据的运行；分页与总数共用此范围。
      const filter = `FROM query_run WHERE user_id=?
        AND source IN (SELECT value FROM json_each(?))
        AND (workbench_session_id IS NULL
          OR NOT EXISTS (SELECT 1 FROM query_run AS newer
            WHERE newer.user_id=query_run.user_id AND newer.workbench_session_id=query_run.workbench_session_id
              AND newer.rowid>query_run.rowid)
          OR EXISTS (SELECT 1 FROM export_audit
            WHERE export_audit.run_id=query_run.id AND export_audit.outcome='created'))
        AND julianday(created_at)>=coalesce(julianday(?), julianday('now',?))
        AND (? IS NULL OR julianday(created_at)<=julianday(?))
        AND (? = ''
          OR instr(lower(coalesce(title,'') || ' ' || source || ' ' || coalesce(json_extract(metadata_json,'$.presentation.type'),'')), ?) > 0
          OR json_extract(metadata_json,'$.presentation.type') IN (SELECT value FROM json_each(?))
          OR source IN (SELECT value FROM json_each(?)))`;
      const args = [
        p.userId,
        JSON.stringify(sources),
        from ?? null,
        `-${days} days`,
        to ?? null,
        to?.length === 10 ? `${to}T23:59:59.999Z` : (to ?? null),
        needle,
        needle,
        JSON.stringify(matchedCharts),
        JSON.stringify(matchedSources),
      ];
      const { total } = db.prepare(`SELECT count(*) AS total ${filter}`).get(...args) as {
        total: number;
      };
      const rows = db
        .prepare(`SELECT * ${filter} ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`)
        .all(...args, limit, offset) as RunRow[];
      return { runs: rows.map(runDocument), total, limit, offset };
    },
    async getRunForDisplay(p: Principal, id: string) {
      const run = getQueryRun(p, id);
      const result = await executeQuery(engine, p, run.query, run.metadata.snapshot_fingerprint);
      return {
        run_id: id,
        query: run.query,
        result,
        ...resultPresentation(result, run.presentation, !!run.query.summary),
        structure_title: result.structure_title,
        explore_url: `${baseUrl}/explore?from_run=${id}`,
      };
    },
    replayQueryRun(p: Principal, id: string) {
      const r = getQueryRun(p, id);
      return runQuery(p, r.query, r.presentation);
    },
  };
}
export type Runs = ReturnType<typeof createRunStore>;
const projectionOptions = projectionSchema.omit({ query: true });
export const inspectInput = projectionOptions
  .extend({
    run_id: name.optional(),
    report_id: name.optional(),
    board_id: name.optional(),
    query: semanticQuery.optional(),
    ...queryOverrides.shape,
  })
  .refine(
    (s) =>
      [s.run_id, s.report_id, s.query].filter(Boolean).length === 1 &&
      (!s.board_id || !!s.report_id) &&
      (!s.run_id || (s.time_override === undefined && s.org_filter === undefined)),
    "Select one source",
  );
export const exportSource = z.strictObject({ run_id: name });
export function createQueryService(
  db: SqliteDatabase,
  engine: DuckDbEngine,
  baseUrl: string,
  runs: Runs,
  reports: Reports,
  boards: Boards,
) {
  async function inspectRecords(p: Principal, input: unknown): Promise<RecordsPage> {
    const projection = {
      sourceKind: "",
      sourceId: "",
      sourceReferenceId: null as string | null,
      fingerprint: engine.snapshot.fingerprint,
      periodLabel: "",
      summary: false,
      runId: "",
      metric: "",
      coords: "{}",
      recordSet: "",
    };
    function audit(outcome: "ok" | "error", count: number | null) {
      const {
        runId,
        recordSet,
        metric,
        coords,
        sourceKind,
        sourceId,
        fingerprint,
        periodLabel,
        summary,
        sourceReferenceId,
      } = projection;
      db.prepare(
        "INSERT INTO record_projection_audit(user_id,run_id,record_set,metric_id,coordinates_json,outcome,row_count,source_kind,source_id,snapshot_fingerprint,period_label,is_summary,source_reference_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        p.userId,
        runId,
        recordSet,
        metric,
        coords,
        outcome,
        count,
        sourceKind,
        sourceId,
        fingerprint,
        periodLabel,
        Number(summary),
        sourceReferenceId,
      );
    }
    try {
      const { run_id, report_id, board_id, query, time_override, org_filter, ...options } =
        inspectInput.parse(input);
      projection.sourceKind = run_id ? "run" : board_id ? "board" : report_id ? "report" : "query";
      projection.summary = Boolean(options.summary);
      const queryOverrides = { time_override, org_filter };
      let expectedFingerprint: string | undefined;
      let effective: SemanticQuery;
      if (run_id) {
        const r = runs.getQueryRun(p, run_id);
        effective = r.query;
        expectedFingerprint = r.metadata.snapshot_fingerprint;
        projection.runId = r.run_id;
      } else if (board_id && report_id) {
        effective = boards.tileQuery(p, board_id, report_id, queryOverrides).query;
        projection.sourceReferenceId = report_id;
      } else if (report_id) {
        effective = effectiveQuery(reports.active(p, report_id).query_ir, queryOverrides).query;
      } else if (query) effective = effectiveQuery(query, queryOverrides).query;
      else throw new ValidationError("Missing source");
      projection.sourceId = run_id ?? board_id ?? report_id ?? hash(JSON.stringify(effective));
      const column = effective.columns.find(
        (c) =>
          c.kind === "metric" &&
          (!options.column || c.key === options.column) &&
          (!options.metric || c.metric === options.metric),
      );
      projection.metric =
        column?.kind === "metric" && engine.catalog.metrics.has(column.metric) ? column.metric : "";
      const { resolution, ...result } = await projectRecords(
        engine,
        p,
        {
          query: effective,
          ...options,
        },
        expectedFingerprint,
      );
      // Audit coordinates come from the resolved aggregate cell.
      projection.coords = JSON.stringify(resolution.cell_coordinates);
      projection.fingerprint = resolution.snapshot_fingerprint;
      projection.periodLabel = resolution.period_label;
      projection.recordSet = result.record_set_id;
      audit("ok", result.rows.length);
      return result;
    } catch (e) {
      audit("error", null);
      throw e;
    }
  }
  function exportAudit(
    p: Principal,
    id: string,
    outcome: "created" | "downloaded" | "error",
    count: number | null = null,
  ) {
    db.prepare("INSERT INTO export_audit(user_id,run_id,outcome,row_count) VALUES(?,?,?,?)").run(
      p.userId,
      id,
      outcome,
      count,
    );
  }
  function createExportTicket(p: Principal, source: z.infer<typeof exportSource>) {
    const { run_id } = exportSource.parse(source);
    let auditRunId = "";
    try {
      const run = runs.getQueryRun(p, run_id);
      auditRunId = run.run_id;
      boundSnapshot(engine, run.metadata.snapshot_fingerprint);
      const token = randomBytes(32).toString("base64url"),
        expires_at = new Date(Date.now() + 900000).toISOString();
      db.prepare("DELETE FROM export_ticket WHERE expires_at<=?").run(new Date().toISOString());
      db.prepare(
        "INSERT INTO export_ticket(token_hash,user_id,run_id,expires_at) VALUES(?,?,?,?)",
      ).run(hash(token), p.userId, run_id, expires_at);
      exportAudit(p, run_id, "created", run.metadata.export_row_count ?? null);
      return {
        download_url: `${baseUrl}/export/${token}`,
        resource_uri: `pa://export/${token}`,
        expires_at,
      };
    } catch (e) {
      exportAudit(p, auditRunId, "error");
      throw e;
    }
  }
  async function downloadExport(p: Principal, token: string) {
    const ticket = db
      .prepare("SELECT run_id FROM export_ticket WHERE token_hash=? AND user_id=? AND expires_at>?")
      .get(hash(token), p.userId, new Date().toISOString()) as { run_id: string } | undefined;
    const id = ticket?.run_id ?? "";
    let finished = false,
      rowCount: number | null = null;
    function finish(outcome: "error" | "downloaded") {
      if (!finished) {
        finished = true;
        exportAudit(p, id, outcome, outcome === "downloaded" ? rowCount : null);
      }
    }
    let response: ReadableStreamDefaultController<Uint8Array> | undefined;
    try {
      if (!ticket) throw new NotFoundError("Export ticket unavailable");
      const run = runs.getQueryRun(p, id),
        csv = streamExportCsv(
          engine,
          p,
          run.query,
          run.metadata.snapshot_fingerprint,
          () => {
            finish("error");
            response?.error(new QueryTimeoutError());
          },
          (count) => {
            rowCount = count;
          },
        ),
        first = await csv.next(),
        encoder = new TextEncoder();
      return new ReadableStream<Uint8Array>({
        start(controller) {
          response = controller;
          if (!first.done) controller.enqueue(encoder.encode(first.value));
        },
        async pull(controller) {
          try {
            const chunk = await csv.next();
            if (chunk.done) {
              finish("downloaded");
              controller.close();
            } else controller.enqueue(encoder.encode(chunk.value));
          } catch (e) {
            finish("error");
            controller.error(e);
          }
        },
        async cancel() {
          await csv.return(undefined);
          finish("error");
        },
      });
    } catch (e) {
      finish("error");
      throw e;
    }
  }
  return { ...runs, inspectRecords, createExportTicket, downloadExport };
}
