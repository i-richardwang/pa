import type { Catalog, ViewerContext } from "@pa/kernel";
import type { OrgScope } from "@pa/semantic";
import type { Principal } from "../engine/access_control.ts";

type Selection = Extract<OrgScope, { kind: "scoped" }>;
type Grant = { all: true } | { all: false; orgs: string[]; paths: string[] };

const CANONICAL_PATH = /^\/(?:[^/]+\/)+$/;

function grantOf(scope: Selection, deptPathIndex?: ReadonlyMap<string, string[]>): Grant {
  const paths = (scope.department_ids ?? []).flatMap((id) => {
    if (CANONICAL_PATH.test(id)) return [id];
    if (!id || id.includes("/")) return [];
    return (deptPathIndex?.get(id) ?? []).filter((p) => CANONICAL_PATH.test(p));
  });
  // 内核把 "*" 视为全量授权，范围授权中的同名组织不得透传。
  const orgs = (scope.organizations ?? []).filter((o) => o && o !== "*");
  return { all: false, orgs: [...new Set(orgs)], paths: [...new Set(paths)] };
}

// 组织名与部门路径的交叉项无法在不读数据的情况下判定包含关系，按失败关闭丢弃。
function intersect(a: Grant, b: Grant): Grant {
  if (a.all) return b;
  if (b.all) return a;
  const within = (path: string, prefixes: string[]) => prefixes.some((p) => path.startsWith(p));
  return {
    all: false,
    orgs: a.orgs.filter((o) => b.orgs.includes(o)),
    paths: [
      ...new Set([
        ...a.paths.filter((p) => within(p, b.paths)),
        ...b.paths.filter((p) => within(p, a.paths)),
      ]),
    ],
  };
}

/** Every sensitivity domain declared on a source or column of the catalog. */
export function catalogSensitivities(catalog: Catalog): string[] {
  const tags = new Set<string>();
  for (const source of Object.values(catalog.sources)) {
    for (const tag of source.sensitivity ?? []) tags.add(tag);
    for (const column of Object.values(source.columns))
      for (const tag of column.sensitivity ?? []) tags.add(tag);
  }
  return [...tags].sort();
}

/**
 * Maps an authenticated principal onto the kernel viewer. The query-level `orgFilter` only narrows
 * `orgScope`; `deptPathIndex` maps a department id to its canonical `/id1/id2/` subtree prefixes.
 */
export function principalToViewer(
  principal: Principal,
  catalog: Catalog,
  deptPathIndex?: ReadonlyMap<string, string[]>,
): ViewerContext {
  const toGrant = (scope: OrgScope | undefined): Grant =>
    !scope || scope.kind === "all" ? { all: true } : grantOf(scope, deptPathIndex);
  const grant = intersect(toGrant(principal.orgScope), toGrant(principal.orgFilter));
  return {
    viewer_id: principal.userId,
    authorized_orgs: grant.all ? ["*"] : grant.orgs,
    authorized_dept_paths: grant.all ? [] : grant.paths,
    capabilities: {
      pii_drilldown:
        principal.role === "admin" || principal.sensitiveScopes.includes("restricted_detail"),
      sensitivities:
        principal.role === "admin" ? catalogSensitivities(catalog) : [...principal.sensitiveScopes],
    },
  };
}
