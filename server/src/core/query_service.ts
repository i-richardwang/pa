import {
  overrides,
  name,
  orgSelection,
  presentation,
  type Presentation,
  type OrgSelection,
  type RecordsPage,
  semanticQuery,
  type SemanticQuery,
} from "@pa/semantic";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resultPresentation } from "./result_presentation.ts";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import { NotFoundError, ValidationError, QueryTimeoutError } from "../engine/errors.ts";
import { executeQuery, streamExportCsv } from "../engine/query_executor.ts";
import { projectRecords, projectionSchema } from "../engine/record_projection.ts";
import type { DuckDbEngine } from "../engine/snapshot_manager.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { historyPage } from "./contracts.ts";
import type { createUsageService } from "./usage_service.ts";
import type { Reports } from "./report_service.ts";
import type { Boards } from "./board_service.ts";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const dateBoundary = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
export const queryHistoryFilter = z.strictObject({
  limit: z.int().min(1).max(200).optional(),
  from: dateBoundary.optional(),
  to: dateBoundary.optional(),
});
const historyRange = historyPage.extend(queryHistoryFilter.pick({ from: true, to: true }).shape);
const runMetadata = z.object({
  presentation,
  org_filter: orgSelection.optional(),
  snapshot_fingerprint: z.string().min(1),
  row_count: z.int(),
  export_row_count: z.int().nonnegative().optional(),
  as_of_month: z.string(),
  duration_ms: z.number(),
});
type RunRow = {
  id: string;
  query_ir_json: string;
  metadata_json: string;
  created_at: string;
  expires_at: string;
};
function runDocument(row: RunRow) {
  const metadata = runMetadata.parse(JSON.parse(row.metadata_json));
  return {
    run_id: row.id,
    query: semanticQuery.parse(JSON.parse(row.query_ir_json)),
    metadata,
    presentation: metadata.presentation,
    created_at: row.created_at,
    expires_at: row.expires_at,
  };
}
export function effectiveQuery(query: SemanticQuery, input: z.input<typeof overrides> = {}) {
  const { time_override, org_filter } = overrides.parse(input);
  const pinned = query.columns.some((c) => c.kind === "metric" && c.time);
  const inherited = query.columns.some(
    (c) => c.kind === "percent_of_total" || (c.kind === "metric" && !c.time),
  );
  const rawOrg = Array.isArray(org_filter)
    ? { organizations: org_filter }
    : (org_filter ?? undefined);
  const orgFilter =
    rawOrg && (rawOrg.organizations?.length || rawOrg.department_ids?.length) ? rawOrg : undefined;
  return {
    query: time_override && inherited ? { ...query, time: time_override } : query,
    orgFilter,
    time_override_status:
      time_override && inherited
        ? pinned
          ? ("partial" as const)
          : ("applied" as const)
        : ("none" as const),
  };
}
function narrowed(p: Principal, selection?: OrgSelection): Principal {
  return selection ? { ...p, orgFilter: { kind: "scoped", ...selection } } : p;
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
    orgFilter?: OrgSelection,
  ) {
    const start = performance.now();
    try {
      const query = semanticQuery.parse(input),
        savedView = presentation.parse(view ?? { type: "table" }),
        result = await executeQuery(engine, narrowed(p, orgFilter), query);
      const display = resultPresentation(result, savedView, !!query.summary);
      const run_id = randomUUID();
      prune();
      const metadata = {
        presentation: savedView,
        org_filter: orgFilter,
        snapshot_fingerprint: result.metadata.snapshot_fingerprint,
        row_count: result.rows.length,
        export_row_count: result.rows.length + result.summary_rows.length,
        as_of_month: result.metadata.as_of_month,
        duration_ms: Math.round(performance.now() - start),
      };
      db.prepare(
        "INSERT INTO query_run(id,user_id,query_ir_json,metadata_json,expires_at) VALUES(?,?,?,?,?)",
      ).run(
        run_id,
        p.userId,
        JSON.stringify(query),
        JSON.stringify(metadata),
        new Date(Date.now() + 30 * 86400000).toISOString(),
      );
      usage.log(p, "run_query", "ok", performance.now() - start);
      return {
        run_id,
        query,
        ...display,
        structure_title: result.structure_title,
        result,
        explore_url: `${baseUrl}/explore?from_run=${run_id}`,
      };
    } catch (e) {
      usage.log(p, "run_query", "error", performance.now() - start);
      throw e;
    }
  }
  return {
    runQuery,
    getQueryRun,
    listQueryRuns(p: Principal, input: unknown = {}) {
      const { days, limit, offset, from, to } = historyRange.parse(input);
      prune();
      return (
        db
          .prepare(
            `SELECT * FROM query_run WHERE user_id=?
             AND julianday(created_at)>=coalesce(julianday(?), julianday('now',?))
             AND (? IS NULL OR julianday(created_at)<=julianday(?))
             ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`,
          )
          .all(
            p.userId,
            from ?? null,
            `-${days} days`,
            to ?? null,
            to?.length === 10 ? `${to}T23:59:59.999Z` : (to ?? null),
            limit,
            offset,
          ) as RunRow[]
      ).map(runDocument);
    },
    async getRunForDisplay(p: Principal, id: string) {
      const run = getQueryRun(p, id);
      const result = await executeQuery(engine, narrowed(p, run.metadata.org_filter), run.query);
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
      return runQuery(p, r.query, r.presentation, r.metadata.org_filter);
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
    ...overrides.shape,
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
    let sourceKind = "",
      sourceId = "",
      fingerprint = engine.snapshot.fingerprint,
      periodLabel = "",
      summary = false;
    let expected: string | undefined;
    let runId = "",
      metric = "",
      coords = "{}",
      recordSet = "";
    function audit(outcome: "ok" | "error", count: number | null) {
      db.prepare(
        "INSERT INTO record_projection_audit(user_id,run_id,record_set,metric_id,coordinates_json,outcome,row_count,source_kind,source_id,snapshot_fingerprint,period_label,is_summary) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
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
      );
    }
    try {
      const { run_id, report_id, board_id, query, time_override, org_filter, ...options } =
        inspectInput.parse(input);
      sourceKind = run_id ? "run" : board_id ? "board" : report_id ? "report" : "query";
      summary = !!options.summary;
      const o = { time_override, org_filter };
      let effective: Pick<ReturnType<typeof effectiveQuery>, "query" | "orgFilter">;
      if (run_id) {
        const r = runs.getQueryRun(p, run_id);
        effective = { query: r.query, orgFilter: r.metadata.org_filter };
        expected = r.metadata.snapshot_fingerprint;
        runId = run_id;
      } else if (board_id && report_id) {
        effective = boards.tileQuery(p, board_id, report_id, o);
      } else if (report_id) {
        effective = effectiveQuery(reports.active(p, report_id).query_ir, o);
      } else if (query) effective = effectiveQuery(query, o);
      else throw new ValidationError("Missing source");
      sourceId = run_id ?? board_id ?? report_id ?? hash(JSON.stringify(effective.query));
      const column = effective.query.columns.find(
        (c) =>
          c.kind === "metric" &&
          (!options.column || c.key === options.column) &&
          (!options.metric || c.metric === options.metric),
      );
      metric =
        column?.kind === "metric" && engine.catalog.metrics.has(column.metric) ? column.metric : "";
      const { resolution, ...result } = await projectRecords(
        engine,
        narrowed(p, effective.orgFilter),
        {
          query: effective.query,
          ...options,
        },
        expected,
      );
      // Only validated aggregate coordinates belong in the audit; search text and records never do.
      coords = JSON.stringify(resolution.cell_coordinates);
      fingerprint = resolution.snapshot_fingerprint;
      periodLabel = resolution.period_label;
      recordSet = result.record_set_id;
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
    try {
      const run = runs.getQueryRun(p, run_id);
      const token = randomBytes(32).toString("base64url"),
        expires_at = new Date(Date.now() + 900000).toISOString();
      db.prepare("DELETE FROM export_ticket WHERE expires_at<=?").run(new Date().toISOString());
      db.prepare(
        "INSERT INTO export_ticket(token_hash,user_id,run_id,expires_at) VALUES(?,?,?,?)",
      ).run(hash(token), p.userId, run_id, expires_at);
      exportAudit(p, run_id, "created", run.metadata.export_row_count ?? null);
      return { download_url: `${baseUrl}/export/${token}`, expires_at };
    } catch (e) {
      exportAudit(p, "", "error");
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
          narrowed(p, run.metadata.org_filter),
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
