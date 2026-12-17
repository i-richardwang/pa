import type { OrgScope, PrincipalView, ScopedOrgScope } from "@pa/kernel/protocol";

/** An authenticated caller; `orgFilter`/`orgFilters` narrow `orgScope` and never widen it. */
export interface Principal extends PrincipalView {
  orgFilter?: ScopedOrgScope;
  orgFilters?: readonly ScopedOrgScope[];
}

/** Organizations and canonical `/id1/id2/` department path prefixes a principal may read. */
export type OrgGrant = { all: true } | { all: false; orgs: string[]; paths: string[] };

const CANONICAL_PATH = /^\/(?:[^/]+\/)+$/;

export function activeOrgFilters(
  principal: Pick<Principal, "orgFilter" | "orgFilters">,
): ScopedOrgScope[] {
  return [...(principal.orgFilter ? [principal.orgFilter] : []), ...(principal.orgFilters ?? [])];
}

/** Appends request-level org narrowing without dropping prior filters or widening `orgScope`. */
export function narrowPrincipal(
  principal: Principal,
  filter?: ScopedOrgScope | readonly ScopedOrgScope[],
): Principal {
  const extra = !filter ? [] : Array.isArray(filter) ? filter : [filter];
  if (!extra.length) return principal;
  const combined = [...activeOrgFilters(principal), ...extra];
  const { orgFilter: _f, orgFilters: _fs, ...base } = principal;
  return combined.length === 1
    ? { ...base, orgFilter: combined[0] }
    : { ...base, orgFilter: combined[0], orgFilters: combined.slice(1) };
}

function grantOf(scope: ScopedOrgScope, deptPathIndex?: ReadonlyMap<string, string[]>): OrgGrant {
  const paths = (scope.department_ids ?? []).flatMap((id) => {
    if (CANONICAL_PATH.test(id)) return [id];
    if (!id || id.includes("/")) return [];
    return (deptPathIndex?.get(id) ?? []).filter((p) => CANONICAL_PATH.test(p));
  });
  // The kernel reads "*" as a full grant, so a scoped grant never passes an org of that name.
  const orgs = (scope.organizations ?? []).filter((o) => o && o !== "*");
  return { all: false, orgs: [...new Set(orgs)], paths: [...new Set(paths)] };
}

const within = (path: string, prefixes: readonly string[]) =>
  prefixes.some((p) => path.startsWith(p));

/** True iff every organization observed under `path` is present in `orgs` (fail closed otherwise). */
export function pathCoveredByOrgs(
  path: string,
  orgs: readonly string[],
  orgsByDeptPath?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (!orgs.length || !orgsByDeptPath) return false;
  const owners = orgsByDeptPath.get(path);
  if (!owners || owners.size === 0) return false;
  for (const org of owners) if (!org || !orgs.includes(org)) return false;
  return true;
}

function intersect(
  a: OrgGrant,
  b: OrgGrant,
  orgsByDeptPath?: ReadonlyMap<string, ReadonlySet<string>>,
): OrgGrant {
  if (a.all) return b;
  if (b.all) return a;
  return {
    all: false,
    orgs: a.orgs.filter((o) => b.orgs.includes(o)),
    paths: [
      ...new Set([
        ...a.paths.filter(
          (p) => within(p, b.paths) || pathCoveredByOrgs(p, b.orgs, orgsByDeptPath),
        ),
        ...b.paths.filter(
          (p) => within(p, a.paths) || pathCoveredByOrgs(p, a.orgs, orgsByDeptPath),
        ),
      ]),
    ],
  };
}

/**
 * The org grant of a principal: `orgScope` intersected with every active request filter. Department
 * ids map through `deptPathIndex` to canonical subtree prefixes, and `orgsByDeptPath` enables
 * org-grant ∩ department-filter intersection without widening across unauthorized organizations.
 */
export function orgGrant(
  principal: Pick<Principal, "orgScope" | "orgFilter" | "orgFilters">,
  deptPathIndex?: ReadonlyMap<string, string[]>,
  orgsByDeptPath?: ReadonlyMap<string, ReadonlySet<string>>,
): OrgGrant {
  const toGrant = (scope: OrgScope | undefined): OrgGrant =>
    !scope || scope.kind === "all" ? { all: true } : grantOf(scope, deptPathIndex);
  let grant = toGrant(principal.orgScope);
  for (const filter of activeOrgFilters(principal))
    grant = intersect(grant, toGrant(filter), orgsByDeptPath);
  return grant;
}

/** Whether a row attributed to `organization` and department `path` falls inside the grant. */
export function grantCovers(grant: OrgGrant, organization: string | null, path: string | null) {
  if (grant.all) return true;
  return (
    (organization !== null && grant.orgs.includes(organization)) ||
    (path !== null && within(path, grant.paths))
  );
}
