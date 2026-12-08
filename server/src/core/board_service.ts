import {
  boardCreate,
  boardPatch,
  boardDefaults,
  queryOverrides,
  revision,
  boardTile,
  type BoardTileDto,
  type ReportPublicationConsent,
} from "@pa/semantic";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import { ConflictError, NotFoundError, PrivateReportsConflictError } from "../engine/errors.ts";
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
type Tile = z.output<typeof boardTile>;
type PublicationOptions = { publish_private_reports?: ReportPublicationConsent[] };

function reportIds(tiles: readonly Tile[]) {
  return new Set(tiles.flatMap((tile) => (tile.type === "report" ? [tile.report_id] : [])));
}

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
      tiles: z.array(boardTile).parse(JSON.parse(tiles_json)),
      default_filters: boardDefaults.parse(JSON.parse(default_filters_json)),
    };
  }
  function get(p: Principal, id: string) {
    const b = document(read(p, id));
    return {
      ...b,
      tiles: b.tiles.map((t): BoardTileDto => {
        if (t.type === "text") return t;
        const target = reports.readableForTile(p, t.report_id);
        if (target.status !== "active")
          return { ...t, available: false, unavailable_reason: target.status };
        const r = target.report;
        return { ...t, available: true, name: r.name, presentation_type: r.presentation.type };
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
  function validateReportTiles(
    p: Principal,
    previous: readonly Tile[],
    next: readonly Tile[],
    shared: boolean,
    consent: readonly ReportPublicationConsent[] = [],
  ) {
    const existing = reportIds(previous);
    const privateReports: PrivateReportsConflictError["details"]["reports"] = [];
    for (const id of reportIds(next)) {
      const added = !existing.has(id);
      if (!added && !shared) continue;
      const target = reports.readableForTile(p, id);
      if (target.status !== "active") {
        if (added) throw new NotFoundError("文档不可用");
        continue;
      }
      const { name, revision, owner_id, visibility } = target.report;
      if (shared && owner_id === p.userId && visibility === "private")
        privateReports.push({ id, name, revision });
    }
    if (!shared) return;
    const accepted = new Map(consent.map(({ id, if_revision }) => [id, if_revision]));
    if (
      consent.length !== privateReports.length ||
      privateReports.some(({ id, revision }) => accepted.get(id) !== revision) ||
      (consent.length > 0 && !reports.publishBoardReports(p, consent))
    )
      throw new PrivateReportsConflictError(privateReports);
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
      const visibility = patch.visibility ?? row.visibility;
      const existing = document(row).tiles;
      validateReportTiles(
        p,
        existing,
        patch.tiles ?? existing,
        archived !== true && visibility === "shared",
        patch.publish_private_reports,
      );
      const updated = db
        .prepare(
          "UPDATE board SET name=?,visibility=?,is_official=?,default_filters_json=?,tiles_json=?,archived_at=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND revision=? RETURNING id",
        )
        .get(
          patch.name ?? row.name,
          visibility,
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
    input: z.input<typeof queryOverrides> = {},
  ) {
    const b = document(read(p, id));
    if (b.archived_at || !b.tiles.some((t) => t.type === "report" && t.report_id === reportId))
      throw new NotFoundError("看板卡片不可用，看板已归档或不包含该报告");
    const target = reports.readableForTile(p, reportId);
    if (target.status !== "active") throw new NotFoundError("看板卡片关联的报告已归档或无权访问");
    const r = target.report,
      o = queryOverrides.parse(input),
      f = b.default_filters;
    const orgDefault =
      f.org_filter_enabled !== false && (f.organizations?.length || f.department_ids?.length)
        ? { organizations: f.organizations, department_ids: f.department_ids }
        : undefined;
    return {
      ...effectiveQuery(r.query_ir, {
        time_override: o.time_override === undefined ? f.time : o.time_override,
        org_filter: o.org_filter === undefined ? orgDefault : o.org_filter,
      }),
      presentation: r.presentation,
      title: r.name,
    };
  }
  return {
    create,
    get,
    tileQuery,
    list: (p: Principal, input: unknown = {}) =>
      listAssets(db, "board", p, input).map((r) => get(p, r.id)),
    update: (p: Principal, id: string, patch: z.input<typeof boardPatch>, ifRevision: number) =>
      change(p, id, patch, ifRevision),
    addReport(
      p: Principal,
      id: string,
      reportId: string,
      ifRevision: number,
      options?: PublicationOptions,
    ) {
      const row = read(p, id);
      editable(p, row);
      if (reports.readableForTile(p, reportId).status !== "active")
        throw new NotFoundError("文档不可用");
      const b = document(row);
      if (b.tiles.some((t) => t.type === "report" && t.report_id === reportId))
        return { ...get(p, id), added: false };
      const y = Math.max(0, ...b.tiles.map((t) => t.y + t.h));
      const updated = change(
        p,
        id,
        {
          tiles: [
            ...b.tiles,
            { id: randomUUID(), type: "report", report_id: reportId, x: 0, y, w: 6, h: 4 },
          ],
          publish_private_reports: options?.publish_private_reports,
        },
        ifRevision,
      );
      return { ...updated, added: true };
    },
    archive: (p: Principal, id: string, ifRevision: number) => change(p, id, {}, ifRevision, true),
    restore: (p: Principal, id: string, ifRevision: number, options?: PublicationOptions) =>
      change(
        p,
        id,
        { publish_private_reports: options?.publish_private_reports },
        ifRevision,
        false,
      ),
    async runTile(
      p: Principal,
      id: string,
      reportId: string,
      input: z.input<typeof queryOverrides> = {},
      signal?: AbortSignal,
    ) {
      const q = tileQuery(p, id, reportId, input);
      return {
        ...(await runs.runQuery(p, q.query, q.presentation, {
          source: "board",
          reconcileChannels: q.changed,
          title: q.title,
          signal,
        })),
        time_override_status: q.time_override_status,
      };
    },
  };
}
export type Boards = ReturnType<typeof createBoardService>;
