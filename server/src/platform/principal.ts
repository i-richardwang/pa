import type { OrgScope, PrincipalView, ScopedOrgScope } from "@pa/kernel/protocol";

/** An authenticated caller; `orgFilter` narrows `orgScope` for one request and never widens it. */
export interface Principal extends PrincipalView {
  orgFilter?: ScopedOrgScope;
}

/** Organizations and canonical `/id1/id2/` department path prefixes a principal may read. */
export type OrgGrant = { all: true } | { all: false; orgs: string[]; paths: string[] };

const CANONICAL_PATH = /^\/(?:[^/]+\/)+$/;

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

// An org name crossed with a department path cannot be compared without reading data: dropped.
function intersect(a: OrgGrant, b: OrgGrant): OrgGrant {
  if (a.all) return b;
  if (b.all) return a;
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

/**
 * The org grant of a principal: `orgScope` intersected with the request `orgFilter`. Department
 * ids map through `deptPathIndex` to their canonical subtree prefixes.
 */
export function orgGrant(
  principal: Pick<Principal, "orgScope" | "orgFilter">,
  deptPathIndex?: ReadonlyMap<string, string[]>,
): OrgGrant {
  const toGrant = (scope: OrgScope | undefined): OrgGrant =>
    !scope || scope.kind === "all" ? { all: true } : grantOf(scope, deptPathIndex);
  return intersect(toGrant(principal.orgScope), toGrant(principal.orgFilter));
}

/** Whether a row attributed to `organization` and department `path` falls inside the grant. */
export function grantCovers(grant: OrgGrant, organization: string | null, path: string | null) {
  if (grant.all) return true;
  return (
    (organization !== null && grant.orgs.includes(organization)) ||
    (path !== null && within(path, grant.paths))
  );
}
