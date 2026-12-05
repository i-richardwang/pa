import {
  type overrides,
  reportCreate,
  reportPatch,
  revision,
  presentation,
  semanticQuery,
  validateQueryFeasibility,
  type SemanticCatalog,
} from "@pa/semantic";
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
  transaction,
  type Asset,
} from "./contracts.ts";
import { effectiveQuery, type Runs } from "./query_service.ts";

type ReportRow = Asset & { query_ir_json: string; presentation_json: string };
function snapshot(row: Pick<ReportRow, "name" | "query_ir_json" | "presentation_json">) {
  return {
    name: row.name,
    query_ir: semanticQuery.parse(JSON.parse(row.query_ir_json)),
    presentation: presentation.parse(JSON.parse(row.presentation_json)),
  };
}
export function createReportService(db: SqliteDatabase, catalog: SemanticCatalog, runs: Runs) {
  function read(p: Principal, id: string) {
    const row = db.prepare("SELECT * FROM report WHERE id=?").get(id) as ReportRow | undefined;
    readable(p, row);
    return row;
  }
  function get(p: Principal, id: string) {
    const row = read(p, id);
    const { query_ir_json, presentation_json, ...fields } = row;
    return {
      ...fields,
      is_official: !!row.is_official,
      ...snapshot({ name: row.name, query_ir_json, presentation_json }),
    };
  }
  function record(p: Principal, id: string) {
    db.prepare(
      "INSERT INTO report_revision(report_id,revision,editor_id,name,query_ir_json,presentation_json) SELECT id,revision,?,name,query_ir_json,presentation_json FROM report WHERE id=?",
    ).run(p.userId, id);
    db.prepare(
      "DELETE FROM report_revision WHERE report_id=? AND revision <= (SELECT revision-20 FROM report WHERE id=?)",
    ).run(id, id);
  }
  function validate(p: Principal, q: z.infer<typeof semanticQuery>) {
    const issues = validateQueryFeasibility(authorizeCatalog(catalog, p), q);
    if (issues.length) throw new ValidationError("Invalid report query", issues);
  }
  function create(p: Principal, input: z.input<typeof reportCreate>) {
    authorOnly(p);
    const data = reportCreate.parse(input);
    if (data.is_official !== undefined) adminOnly(p);
    validate(p, data.query);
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
        JSON.stringify(data.presentation ?? { type: "table" }),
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
      if (patch.query) validate(p, patch.query);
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
    listRevisions(p: Principal, id: string) {
      const row = read(p, id);
      editable(p, row);
      return (
        db
          .prepare("SELECT * FROM report_revision WHERE report_id=? ORDER BY revision DESC")
          .all(id) as RevisionRow[]
      ).map((r) => ({
        ...snapshot(r),
        revision: r.revision,
        editor_id: r.editor_id,
        created_at: r.created_at,
      }));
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
    async run(p: Principal, id: string, input: z.input<typeof overrides> = {}) {
      const r = active(p, id),
        q = effectiveQuery(r.query_ir, input);
      return {
        ...(await runs.runQuery(p, q.query, r.presentation, q.orgFilter)),
        time_override_status: q.time_override_status,
      };
    },
  };
}
export type Reports = ReturnType<typeof createReportService>;
