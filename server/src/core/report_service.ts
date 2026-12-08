import {
  defaultPresentation,
  type queryOverrides,
  reportCreate,
  reportPatch,
  reportRevisionDto,
  revision,
  presentation,
  semanticQuery,
  validateQueryFeasibility,
  validateStaticPresentation,
  type Presentation,
  type SemanticQuery,
  type ReportPublicationConsent,
} from "@pa/semantic";
import type { DuckDbEngine } from "../engine/snapshot_manager.ts";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { authorizeCatalog, type Principal } from "../engine/access_control.ts";
import { ConflictError, NotFoundError, ValidationError } from "../engine/errors.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import {
  adminOnly,
  authorOnly,
  editable,
  listAssets,
  readable,
  canRead,
  transaction,
  type Asset,
} from "./contracts.ts";
import { getUserProfiles } from "./auth.ts";
import { effectiveQuery, type Runs } from "./query_service.ts";

type ReportRow = Asset & { query_ir_json: string; presentation_json: string };
function snapshot(row: Pick<ReportRow, "name" | "query_ir_json" | "presentation_json">) {
  return {
    name: row.name,
    query_ir: semanticQuery.parse(JSON.parse(row.query_ir_json)),
    presentation: presentation.parse(JSON.parse(row.presentation_json)),
  };
}
export function createReportService(
  db: SqliteDatabase,
  engine: DuckDbEngine,
  runs: Runs,
  authDb?: SqliteDatabase,
) {
  function lookup(id: string) {
    return db.prepare("SELECT * FROM report WHERE id=?").get(id) as ReportRow | undefined;
  }
  function read(p: Principal, id: string) {
    const row = lookup(id);
    readable(p, row);
    return row;
  }
  function document(row: ReportRow) {
    const { query_ir_json, presentation_json, name, is_official, ...fields } = row;
    return {
      ...fields,
      is_official: Boolean(is_official),
      ...snapshot({ name, query_ir_json, presentation_json }),
    };
  }
  function get(p: Principal, id: string) {
    return document(read(p, id));
  }
  function readableForTile(p: Principal, id: string) {
    const row = lookup(id);
    if (!row || !canRead(p, row)) return { status: "unavailable" as const };
    if (row.archived_at)
      return { status: row.owner_id === p.userId ? "archived" : "unavailable" } as const;
    return { status: "active" as const, report: document(row) };
  }
  function record(p: Principal, id: string) {
    db.prepare(
      "INSERT INTO report_revision(report_id,revision,editor_id,name,query_ir_json,presentation_json) SELECT id,revision,?,name,query_ir_json,presentation_json FROM report WHERE id=?",
    ).run(p.userId, id);
    db.prepare(
      "DELETE FROM report_revision WHERE report_id=? AND revision <= (SELECT revision-20 FROM report WHERE id=?)",
    ).run(id, id);
  }
  function validate(p: Principal, q: SemanticQuery, view: Presentation) {
    const catalog = authorizeCatalog(engine.catalog, p);
    const options = { as_of_month: engine.snapshot.asOfMonth };
    const issues = validateQueryFeasibility(catalog, q, options);
    if (issues.length) throw new ValidationError("Invalid report query", issues);
    try {
      validateStaticPresentation(catalog, q, view, options);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : "报告展示设置无效");
    }
  }
  function create(p: Principal, input: z.input<typeof reportCreate>) {
    authorOnly(p);
    const data = reportCreate.parse(input);
    if (data.is_official !== undefined) adminOnly(p);
    const view =
      data.presentation ??
      defaultPresentation(data.query, authorizeCatalog(engine.catalog, p), {
        as_of_month: engine.snapshot.asOfMonth,
      });
    validate(p, data.query, view);
    const id = randomUUID();
    return transaction(db, () => {
      db.prepare(
        "INSERT INTO report(id,owner_id,name,visibility,query_ir_json,presentation_json,is_official) VALUES(?,?,?,?,?,?,?)",
      ).run(
        id,
        p.userId,
        data.name,
        data.visibility ?? "private",
        JSON.stringify(data.query),
        JSON.stringify(view),
        Number(data.is_official ?? false),
      );
      record(p, id);
      return get(p, id);
    });
  }
  function change(
    p: Principal,
    id: string,
    input: z.input<typeof reportPatch>,
    ifRevision: number,
    archived?: boolean,
  ) {
    const patch = reportPatch.parse(input);
    revision.parse(ifRevision);
    return transaction(db, () => {
      const row = read(p, id);
      editable(p, row);
      if (row.revision !== ifRevision) throw new ConflictError();
      if (patch.is_official !== undefined) adminOnly(p);
      if (patch.query || patch.presentation) {
        const saved = snapshot(row);
        validate(p, patch.query ?? saved.query_ir, patch.presentation ?? saved.presentation);
      }
      const result = db
        .prepare(
          "UPDATE report SET name=?,visibility=?,is_official=?,query_ir_json=?,presentation_json=?,archived_at=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND revision=? RETURNING id",
        )
        .get(
          patch.name ?? row.name,
          patch.visibility ?? row.visibility,
          Number(patch.is_official ?? row.is_official),
          patch.query ? JSON.stringify(patch.query) : row.query_ir_json,
          patch.presentation ? JSON.stringify(patch.presentation) : row.presentation_json,
          archived === undefined ? row.archived_at : archived ? new Date().toISOString() : null,
          id,
          ifRevision,
        );
      if (!result) throw new ConflictError();
      record(p, id);
      return get(p, id);
    });
  }
  type RevisionRow = Pick<
    ReportRow,
    "name" | "query_ir_json" | "presentation_json" | "revision" | "created_at"
  > & { editor_id: string };
  function active(p: Principal, id: string) {
    const r = get(p, id);
    if (r.archived_at) throw new NotFoundError("Report archived");
    return r;
  }
  return {
    create,
    get,
    active,
    update: (p: Principal, id: string, patch: z.input<typeof reportPatch>, ifRevision: number) =>
      change(p, id, patch, ifRevision),
    list: (p: Principal, input: unknown = {}) =>
      listAssets(db, "report", p, input).map((r) => get(p, r.id)),
    readableForTile,
    publishBoardReports(p: Principal, targets: readonly ReportPublicationConsent[]) {
      authorOnly(p);
      const publish = db.prepare(`UPDATE report SET visibility='shared', revision=revision+1,
        updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_id=? AND visibility='private'
        AND archived_at IS NULL AND revision=? RETURNING id`);
      for (const { id, if_revision } of targets) {
        if (!publish.get(id, p.userId, if_revision)) return false;
        record(p, id);
      }
      return true;
    },
    listRevisions(p: Principal, id: string) {
      const row = read(p, id);
      editable(p, row);
      const rows = db
        .prepare("SELECT * FROM report_revision WHERE report_id=? ORDER BY revision DESC")
        .all(id) as RevisionRow[];
      const users = getUserProfiles(
        authDb,
        rows.map((r) => r.editor_id),
      );
      return rows.map((r) => {
        const editor = users.get(r.editor_id);
        return reportRevisionDto.parse({
          ...snapshot(r),
          revision: r.revision,
          editor_id: r.editor_id,
          editor_name: editor?.name,
          editor_email: editor?.email,
          created_at: r.created_at,
        });
      });
    },
    restoreRevision(p: Principal, id: string, target: number, ifRevision: number) {
      editable(p, read(p, id));
      const row = db
        .prepare("SELECT * FROM report_revision WHERE report_id=? AND revision=?")
        .get(id, revision.parse(target)) as RevisionRow | undefined;
      if (!row) throw new NotFoundError("Revision unavailable");
      const v = snapshot(row);
      return change(
        p,
        id,
        { name: v.name, query: v.query_ir, presentation: v.presentation },
        ifRevision,
      );
    },
    archive: (p: Principal, id: string, r: number) => change(p, id, {}, r, true),
    restore: (p: Principal, id: string, r: number) => change(p, id, {}, r, false),
    async run(
      p: Principal,
      id: string,
      input: z.input<typeof queryOverrides> = {},
      signal?: AbortSignal,
    ) {
      const r = active(p, id),
        q = effectiveQuery(r.query_ir, input);
      return {
        ...(await runs.runQuery(p, q.query, r.presentation, {
          reconcileChannels: q.changed,
          source: "report",
          title: r.name,
          signal,
        })),
        time_override_status: q.time_override_status,
      };
    },
  };
}
export type Reports = ReturnType<typeof createReportService>;
