import {
  authErrorMessage,
  authStatusMessage,
  type visibility,
  type AppErrorCode,
  type AppErrorPayload,
} from "@pa/semantic";
import { z } from "zod";
import { APIError } from "better-auth";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
  EngineError,
  LimitExceededError,
  PrivateReportsConflictError,
} from "../engine/errors.ts";
import type { Principal } from "../engine/access_control.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
export const listFilter = z.object({
  scope: z.enum(["all", "mine", "official", "archived"]).default("all"),
  search: z.string().optional(),
});
export function adminOnly(p: Principal) {
  if (p.role !== "admin") throw new ForbiddenError();
}
export function authorOnly(p: Principal) {
  if (p.role === "viewer") throw new ForbiddenError();
}
export type Asset = {
  id: string;
  owner_id: string;
  name: string;
  visibility: z.infer<typeof visibility>;
  is_official: number;
  revision: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};
export function canRead(p: Principal, row: Asset) {
  return (
    row.owner_id === p.userId ||
    (row.visibility === "shared" && (!row.archived_at || p.role === "admin"))
  );
}
export function readable(p: Principal, row: Asset | undefined): asserts row is Asset {
  if (!row || !canRead(p, row)) throw new NotFoundError("文档不可用");
}
export function editable(p: Principal, row: Asset) {
  authorOnly(p);
  if (row.owner_id !== p.userId && !(p.role === "admin" && row.visibility === "shared"))
    throw new ForbiddenError();
}
export function transaction<T>(db: SqliteDatabase, fn: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
const codes: Record<number, AppErrorCode> = {
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "LIMIT_EXCEEDED",
  422: "VALIDATION_ERROR",
  429: "TOO_MANY_REQUESTS",
  504: "QUERY_TIMEOUT",
};
export function describeError(e: unknown): { status: number; error: AppErrorPayload } {
  if (e instanceof z.ZodError)
    return {
      status: 400,
      error: {
        code: "VALIDATION_ERROR",
        message: "请求字段无效",
        details: e.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      },
    };
  if (e instanceof APIError && e.statusCode >= 400 && e.statusCode < 500) {
    const code = e.body?.error ?? e.body?.code;
    const status = code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" ? 409 : e.statusCode;
    const message =
      authErrorMessage(code) ?? authStatusMessage(status) ?? "认证请求失败，请检查请求后重试";
    return { status, error: { code: codes[status] ?? "INTERNAL_ERROR", message } };
  }
  if (e instanceof EngineError) {
    const status = e.status;
    return {
      status,
      error: {
        code:
          e instanceof LimitExceededError
            ? "LIMIT_EXCEEDED"
            : e instanceof PrivateReportsConflictError
              ? "private_reports_on_shared_board"
              : (codes[status] ?? "INTERNAL_ERROR"),
        message: e.message,
        ...(e instanceof ValidationError && e.diagnostics && { diagnostics: e.diagnostics }),
        ...(e instanceof LimitExceededError && { details: { limit: e.limit, actual: e.actual } }),
        ...(e instanceof PrivateReportsConflictError && {
          details: e.details,
        }),
      },
    };
  }
  return { status: 500, error: { code: "INTERNAL_ERROR", message: "服务暂时不可用" } };
}
export function listAssets(
  db: SqliteDatabase,
  table: "report" | "board",
  p: Principal,
  input: unknown,
) {
  const { scope, search } = listFilter.parse(input);
  const archived = scope === "archived";
  const access = archived
    ? "(owner_id=? OR (?='admin' AND visibility='shared'))"
    : "(owner_id=? OR visibility='shared')";
  return db
    .prepare(`SELECT id FROM ${table}
    WHERE ${access} AND archived_at IS ${archived ? "NOT NULL" : "NULL"}
      AND (?<>'mine' OR owner_id=?) AND (?<>'official' OR is_official=1)
      AND instr(lower(name),lower(?))>0
    ORDER BY updated_at DESC,id`)
    .all(p.userId, ...(archived ? [p.role] : []), scope, p.userId, scope, search ?? "") as {
    id: string;
  }[];
}
