import {
  applyPolicy,
  extractPolicy,
  implicitScanColumns,
  policyMeet,
  rlsFor,
  typeCheck,
  watermarkDate,
  type AnalysisUnit,
  type Catalog,
  type ParamType,
  type PublicationManifest,
  type UnitResolver,
  type ViewerContext,
} from "@pa/kernel";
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

/** Catalog as a viewer may see it: sources and columns of unauthorized sensitivity are removed. */
export function catalogForViewer(catalog: Catalog, viewer: ViewerContext): Catalog {
  const granted = new Set(viewer.capabilities.sensitivities);
  const allowed = (tags: string[] | undefined) => (tags ?? []).every((t) => granted.has(t));
  const sources = Object.values(catalog.sources)
    .filter((s) => {
      if (!allowed(s.sensitivity)) return false;
      const implicit = implicitScanColumns(s, { mode: "all_history" }, rlsFor(viewer, s));
      return implicit.every(
        (c) =>
          allowed(s.columns[c]?.sensitivity) &&
          (!s.columns[c]?.pii || viewer.capabilities.pii_drilldown),
      );
    })
    .map((s) => {
      const columns = Object.entries(s.columns).filter(([, c]) => allowed(c.sensitivity));
      return [s.id, { ...s, columns: Object.fromEntries(columns) }] as const;
    });
  return { sources: Object.fromEntries(sources) };
}

/**
 * A historical catalog under today's governance: replaying an older publication obeys the meet of
 * both policies and never resurrects revoked access.
 */
export const applyCurrentGovernance = (historical: Catalog, current: Catalog): Catalog =>
  applyPolicy(historical, policyMeet(extractPolicy(historical), extractPolicy(current)));

/**
 * Required params without a value or default get typed placeholders; time placeholders sit at the
 * earliest watermark so state reads never pass their publication.
 */
function sampleParams(
  unit: AnalysisUnit,
  given: Record<string, unknown>,
  manifest: PublicationManifest,
): Record<string, unknown> {
  const day = Object.values(manifest.watermarks).map(watermarkDate).sort()[0] ?? "2000-01-01";
  const placeholder: Record<ParamType, unknown> = {
    string: "",
    number: 0,
    boolean: false,
    date: day,
    month: day.slice(0, 7),
    year: Number(day.slice(0, 4)),
    string_list: [""],
    number_list: [0],
  };
  return Object.fromEntries(
    unit.params.map((p) => [p.name, given[p.name] ?? p.default ?? placeholder[p.type]]),
  );
}

/**
 * A certified unit is listed exactly when the single admissibility boundary admits it for the
 * viewer: `typeCheck` with `require_aggregated` and host `plugin_ids`, the same gate as execution,
 * cards and replays.
 */
export function unitVisibleToViewer(
  unit: AnalysisUnit,
  registry: UnitResolver,
  catalog: Catalog,
  manifest: PublicationManifest,
  viewer: ViewerContext,
  pluginIds: readonly string[] = [],
): boolean {
  const sample = unit.assertions?.[0];
  return typeCheck({
    unit,
    catalog,
    registry,
    viewer,
    manifest,
    clock: sample?.clock ?? { kind: "latest" },
    params: sampleParams(unit, sample?.params ?? {}, manifest),
    plugin_ids: pluginIds,
    require_aggregated: true,
  }).ok;
}

const covers = (paths: string[], path: string) => paths.some((p) => path.startsWith(p));

/** `current` can see everything `recorded` could: org scope, sensitivities and real-name drilldown. */
export function viewerSubsumes(current: ViewerContext, recorded: ViewerContext): boolean {
  const caps = current.capabilities;
  if (!recorded.capabilities.sensitivities.every((t) => caps.sensitivities.includes(t)))
    return false;
  if (recorded.capabilities.pii_drilldown && !caps.pii_drilldown) return false;
  if (current.authorized_orgs.includes("*")) return true;
  if (recorded.authorized_orgs.includes("*")) return false;
  const paths = current.authorized_dept_paths ?? [];
  return (
    recorded.authorized_orgs.every((o) => current.authorized_orgs.includes(o)) &&
    (recorded.authorized_dept_paths ?? []).every((p) => covers(paths, p))
  );
}
