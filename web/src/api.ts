import { useLayoutEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Presentation } from "@pa/result-view";
import type { QueryResult, SemanticQuery } from "@pa/semantic";
import type { createCatalogService } from "../../server/src/core/catalog_service.ts";
import type { Boards } from "../../server/src/core/board_service.ts";
import type { Reports } from "../../server/src/core/report_service.ts";
import type { Principal } from "../../server/src/engine/access_control.ts";
export type { Principal };
export type Catalog = ReturnType<ReturnType<typeof createCatalogService>["getCatalog"]>;
export type Report = ReturnType<Reports["get"]>;
export type Board = ReturnType<Boards["get"]>;
export type Tile = Board["tiles"][number];
export interface Run {
  run_id: string;
  result: QueryResult;
  query: SemanticQuery;
  presentation: Presentation;
  explore_url: string;
  time_override_status?: "applied" | "none" | "partial";
}
export interface RecordsPage {
  title: string;
  fields: { member: string; title: string }[];
  rows: Record<string, unknown>[];
  total_matched: number;
  offset: number;
  limit: number;
  has_more: boolean;
  data_as_of: string;
}
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export async function api<T>(
  url: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(url, {
    method,
    signal,
    ...(body !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data = await r.json();
  if (!r.ok) {
    if (r.status === 401 && location.pathname !== "/login")
      location.replace(
        "/login?" +
          new URLSearchParams({ redirect: location.pathname + location.search + location.hash }),
      );
    throw new ApiError(
      r.status,
      data.error?.details?.[0]?.message ?? data.error?.message ?? data.message ?? r.statusText,
    );
  }
  return data;
}
export function useResource<T>(url: string, enabled = true) {
  return useQuery({
    queryKey: [url],
    queryFn: ({ signal }) => api<T>(url, undefined, "GET", signal),
    enabled,
  });
}
export function canEdit(asset: Pick<Board, "visibility" | "owner_id">, p: Principal) {
  return (
    p.role !== "viewer" &&
    (p.userId === asset.owner_id || (p.role === "admin" && asset.visibility === "shared"))
  );
}
export async function downloadCsv(run_id: string) {
  const { download_url } = await api<{ download_url: string }>("/api/query/export", { run_id });
  const a = document.createElement("a");
  a.href = download_url;
  a.download = "pa_export.csv";
  a.click();
}
const dirtyEditors = new Set<symbol>();
export function useUnsavedGuard(dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    const editor = Symbol();
    dirtyEditors.add(editor);
    function beforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = "";
    }
    addEventListener("beforeunload", beforeUnload);
    return () => {
      dirtyEditors.delete(editor);
      removeEventListener("beforeunload", beforeUnload);
    };
  }, [dirty]);
}
export function navigate(path: string, replace = false) {
  if (dirtyEditors.size && !window.confirm("有未保存的更改，确定离开吗？")) return;
  if (replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}
export function safeRedirect(raw: string | null) {
  if (!raw) return "/boards";
  try {
    const u = new URL(raw, location.origin);
    return u.origin === location.origin && u.pathname !== "/login" ? u.href : "/boards";
  } catch {
    return "/boards";
  }
}
