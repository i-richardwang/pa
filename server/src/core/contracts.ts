import { presentationIntent, visualPreferences, semanticQuery, timeSpec } from "@pa/semantic";
import { z } from "zod";
import { APIError } from "better-auth";
import { ForbiddenError, NotFoundError, ValidationError, EngineError } from "../engine/errors.ts";
import type { Principal } from "../engine/access_control.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
export const name = z.string().trim().min(1).max(300);
export const names = z.array(name).max(500);
export const orgSelection = z.strictObject({
  organizations: names.optional(),
  department_ids: z
    .array(name.refine((v) => !v.includes("/")))
    .max(500)
    .optional(),
});
export const orgScope = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  orgSelection.extend({ kind: z.literal("scoped") }),
]);
export const authorization = z.strictObject({
  role: z.enum(["viewer", "analyst", "admin"]),
  orgScope,
  sensitiveScopes: names,
});
export const visibility = z.enum(["private", "shared"]);
export const presentation = presentationIntent.extend({
  preferences: visualPreferences.optional(),
});
export const queryInput = z.strictObject({
  org_filter: orgSelection.optional(),
  query: semanticQuery,
  presentation: presentation.optional(),
});
export const reportCreate = queryInput.omit({ org_filter: true }).extend({
  name,
  visibility: visibility.optional(),
  is_official: z.boolean().optional(),
});
export const reportPatch = reportCreate.partial();
export const overrides = z.strictObject({
  time_override: timeSpec.nullish(),
  org_filter: z.union([names, orgSelection]).nullish(),
});
export const defaults = orgSelection.extend({
  time: timeSpec.nullish(),
  org_filter_enabled: z.boolean().optional(),
});
const position = {
  x: z.int().min(0).max(11),
  y: z.int().nonnegative(),
  w: z.int().min(1).max(12),
  h: z.int().positive(),
};
export const tile = z
  .discriminatedUnion("type", [
    z.strictObject({
      ...position,
      id: name.optional(),
      type: z.literal("report"),
      report_id: name,
    }),
    z.strictObject({
      ...position,
      id: name.optional(),
      type: z.literal("text"),
      text: z.string().max(30000),
    }),
  ])
  .refine((t) => t.x + t.w <= 12, "Tile exceeds grid width");
export const boardCreate = z.strictObject({ name, visibility: visibility.optional() });
export const boardPatch = boardCreate.partial().extend({
  is_official: z.boolean().optional(),
  default_filters: defaults.optional(),
  tiles: z.array(tile).max(200).optional(),
});
export const revision = z.int().positive();
export const page = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export const historyPage = page.extend({
  days: z.coerce.number().int().min(1).max(365).default(30),
});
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
export function readable(p: Principal, row: Asset | undefined): asserts row is Asset {
  if (
    !row ||
    (row.owner_id !== p.userId &&
      p.role !== "admin" &&
      (row.visibility !== "shared" || row.archived_at))
  )
    throw new NotFoundError("Document unavailable");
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
export function describeError(e: unknown) {
  if (e instanceof z.ZodError)
    return {
      status: 400,
      error: {
        code: "validation_error",
        message: "Invalid input",
        hint: "Check the fields listed in details.",
        details: e.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      },
    };
  if (e instanceof EngineError) {
    const details = e instanceof ValidationError ? (e.diagnostics ?? []) : [];
    return {
      status: e.status,
      error: {
        code: e.name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase(),
        message: e.message,
        hint: details[0]?.suggestion ?? (e.status === 409 ? "Reload and retry." : null),
        details,
      },
    };
  }
  if (e instanceof APIError && e.statusCode < 500)
    return {
      status: e.statusCode,
      error: { code: "account_request_error", message: e.message, hint: null, details: [] },
    };
  return {
    status: 500,
    error: { code: "internal_error", message: "Internal server error", hint: null, details: [] },
  };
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
    ? "(owner_id=? OR ?='admin')"
    : "(owner_id=? OR ?='admin' OR visibility='shared')";
  return db
    .prepare(`SELECT id FROM ${table}
    WHERE ${access} AND archived_at IS ${archived ? "NOT NULL" : "NULL"}
      AND (?<>'mine' OR owner_id=?) AND (?<>'official' OR is_official=1)
      AND instr(lower(name),lower(?))>0
    ORDER BY updated_at DESC,id`)
    .all(p.userId, p.role, scope, p.userId, scope, search ?? "") as { id: string }[];
}
