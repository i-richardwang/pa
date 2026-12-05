import { boardCreate, boardPatch, defaults, overrides, revision, tile } from "@pa/semantic";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import { ConflictError, ForbiddenError, NotFoundError } from "../engine/errors.ts";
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
import type { Reports } from "./report_service.ts";

type BoardRow = Asset & { tiles_json: string; default_filters_json: string };
export function createBoardService(db: SqliteDatabase, reports: Reports, runs: Runs) {
  function read(p: Principal, id: string) {
    const row = db.prepare("SELECT * FROM board WHERE id=?").get(id) as BoardRow | undefined;
    readable(p, row);
    return row;
  }
  function document(row: BoardRow) {
    const { tiles_json, default_filters_json, ...rest } = row;
    return {
      ...rest,
      is_official: !!row.is_official,
      tiles: z.array(tile).parse(JSON.parse(tiles_json)),
      default_filters: defaults.parse(JSON.parse(default_filters_json)),
    };
  }
  function get(p: Principal, id: string) {
    const b = document(read(p, id));
    return {
      ...b,
      tiles: b.tiles.map((t) => {
        if (t.type === "text") return t;
        try {
          const r = reports.active(p, t.report_id);
          return { ...t, available: true, name: r.name, presentation_type: r.presentation.type };
        } catch (e) {
          if (!(e instanceof NotFoundError)) throw e;
          return { ...t, available: false };
        }
      }),
    };
  }
  function create(p: Principal, input: z.input<typeof boardCreate>) {
    authorOnly(p);
    const data = boardCreate.parse(input),
      id = randomUUID();
    db.prepare("INSERT INTO board(id,owner_id,name,visibility) VALUES(?,?,?,?)").run(
      id,
      p.userId,
      data.name,
      data.visibility ?? "private",
    );
    return get(p, id);
  }
  function change(
    p: Principal,
    id: string,
    input: z.input<typeof boardPatch>,
    ifRevision: number,
    archived?: boolean,
  ) {
    const patch = boardPatch.parse(input);
    return transaction(db, () => {
      const row = read(p, id);
      editable(p, row);
      if (revision.parse(ifRevision) !== row.revision) throw new ConflictError();
      if (patch.is_official !== undefined) adminOnly(p);
      if (patch.tiles && archived === undefined) {
        const existing = new Set(
          document(row)
            .tiles.filter((t) => t.type === "report")
            .map((t) => t.report_id),
        );
        for (const t of patch.tiles) {
          if (t.type === "report" && !existing.has(t.report_id)) {
            const r = reports.active(p, t.report_id);
            if (r.owner_id !== p.userId && r.visibility !== "shared") throw new ForbiddenError();
          }
        }
      }
      const updated = db
        .prepare(
          "UPDATE board SET name=?,visibility=?,is_official=?,default_filters_json=?,tiles_json=?,archived_at=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND revision=? RETURNING id",
        )
        .get(
          patch.name ?? row.name,
          patch.visibility ?? row.visibility,
          Number(patch.is_official ?? row.is_official),
          patch.default_filters ? JSON.stringify(patch.default_filters) : row.default_filters_json,
          patch.tiles ? JSON.stringify(patch.tiles) : row.tiles_json,
          archived === undefined ? row.archived_at : archived ? new Date().toISOString() : null,
          id,
          row.revision,
        );
      if (!updated) throw new ConflictError();
      return get(p, id);
    });
  }
  function tileQuery(
    p: Principal,
    id: string,
    reportId: string,
    input: z.input<typeof overrides> = {},
  ) {
    const b = document(read(p, id));
    if (b.archived_at || !b.tiles.some((t) => t.type === "report" && t.report_id === reportId))
      throw new NotFoundError("Tile unavailable");
    const r = reports.active(p, reportId),
      o = overrides.parse(input),
      f = b.default_filters;
    const orgDefault =
      f.org_filter_enabled && (f.organizations?.length || f.department_ids?.length)
        ? { organizations: f.organizations, department_ids: f.department_ids }
        : undefined;
    return {
      ...effectiveQuery(r.query_ir, {
        time_override: o.time_override === undefined ? f.time : o.time_override,
        org_filter: o.org_filter === undefined ? orgDefault : o.org_filter,
      }),
      presentation: r.presentation,
    };
  }
  return {
    create,
    get,
    tileQuery,
    list: (p: Principal, input: unknown = {}) =>
      listAssets(db, "board", p, input).map((r) => get(p, r.id)),
    update: (p: Principal, id: string, patch: z.input<typeof boardPatch>, ifRevision: number) =>
      change(p, id, patch, revision.parse(ifRevision)),
    addReport(p: Principal, id: string, reportId: string, ifRevision: number) {
      const b = document(read(p, id));
      const y = Math.max(0, ...b.tiles.map((t) => t.y + t.h));
      return change(
        p,
        id,
        {
          tiles: [
            ...b.tiles,
            { id: randomUUID(), type: "report", report_id: reportId, x: 0, y, w: 6, h: 4 },
          ],
        },
        revision.parse(ifRevision),
      );
    },
    archive: (p: Principal, id: string, ifRevision: number) => change(p, id, {}, ifRevision, true),
    restore: (p: Principal, id: string, ifRevision: number) => change(p, id, {}, ifRevision, false),
    async runTile(
      p: Principal,
      id: string,
      reportId: string,
      input: z.input<typeof overrides> = {},
    ) {
      const q = tileQuery(p, id, reportId, input);
      return {
        ...(await runs.runQuery(p, q.query, q.presentation, q.orgFilter)),
        time_override_status: q.time_override_status,
      };
    },
  };
}
export type Boards = ReturnType<typeof createBoardService>;
