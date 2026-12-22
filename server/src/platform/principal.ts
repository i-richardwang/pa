import { isDeptId, isDeptPath, type OrgClause, orgClauseAdmits } from "@pa/kernel";
import type { ScopedOrgScope } from "@pa/kernel/protocol";
import type { PrincipalView } from "../protocol/accounts.ts";

/** An authenticated caller; `orgFilter`/`orgFilters` narrow `orgScope` and never widen it. */
export interface Principal extends PrincipalView {
  orgFilter?: ScopedOrgScope;
  orgFilters?: readonly ScopedOrgScope[];
}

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

/**
 * A grant follows the department id; an entry stored as a canonical `/id1/id2/` path stays a prefix.
 * An entry that is neither grants nothing.
 */
function clauseOf(scope: ScopedOrgScope): OrgClause {
  const entries = scope.department_ids ?? [];
  const paths = entries.filter(isDeptPath);
  return {
    orgs: [...new Set((scope.organizations ?? []).filter(Boolean))],
    dept_ids: [...new Set(entries.filter(isDeptId))],
    ...(paths.length && { dept_paths: [...new Set(paths)] }),
  };
}

/**
 * Org authorization of a principal in conjunctive normal form: `orgScope` and every active request
 * filter each contribute one clause, so narrowing is an exact intersection decided per row.
 */
export function orgClauses(
  principal: Pick<Principal, "orgScope" | "orgFilter" | "orgFilters">,
): OrgClause[] {
  return [principal.orgScope, ...activeOrgFilters(principal)].flatMap((scope) =>
    scope.kind === "all" ? [] : [clauseOf(scope)],
  );
}

/** Whether a row attributed to `organization` and department `path` passes every clause. */
export function orgAdmits(
  clauses: readonly OrgClause[],
  organization: string | null,
  path: string | null,
): boolean {
  return clauses.every((clause) => orgClauseAdmits(clause, organization, path));
}
