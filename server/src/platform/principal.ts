import { clauseOf, type OrgClause, orgClauseAdmits } from "@pa/kernel";
import type { OrgScope, ScopedOrgScope } from "@pa/kernel/protocol";
import type { PrincipalView } from "../protocol/accounts.ts";

/** An authenticated caller: who it is and what it is granted, nothing about what it asks for. */
export type Principal = PrincipalView;

/**
 * Org authorization in conjunctive normal form: the grant and every clause a view narrows it by
 * each contribute one clause, so narrowing is an exact intersection decided per row.
 */
export function orgClauses(
  grant: OrgScope,
  narrowing: readonly ScopedOrgScope[] = [],
): OrgClause[] {
  return [grant, ...narrowing].flatMap((scope) => (scope.kind === "all" ? [] : [clauseOf(scope)]));
}

/** Whether a row attributed to `organization` and department `path` passes every clause. */
export function orgAdmits(
  clauses: readonly OrgClause[],
  organization: string | null,
  path: string | null,
): boolean {
  return clauses.every((clause) => orgClauseAdmits(clause, organization, path));
}
