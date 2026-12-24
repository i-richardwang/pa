import { z } from "zod";
import {
  checkDefinition,
  own,
  governs,
  implicitScanColumns,
  rlsFor,
  type AnalysisUnit,
  type Catalog,
  type GovernancePolicy,
  type OrgClause,
  type Publication,
  type UnitResolver,
  type ViewerContext,
  type ViewSpec,
} from "@pa/kernel";
import type { OrgScope } from "@pa/kernel/protocol";
import { orgClauses, type Principal } from "../platform/principal.ts";
import type { Role } from "../protocol/accounts.ts";
import type { GrantableSensitivity } from "../protocol/workspace.ts";

const withoutDrilldown = (viewer: ViewerContext): ViewerContext => ({
  ...viewer,
  capabilities: { ...viewer.capabilities, pii_drilldown: false },
});

/** What narrows a caller's grant for one read: the organization scope of the view being read. */
export type ViewScope = Pick<ViewSpec, "org_scope">;
/** Discovery reads no view, so it sees the caller's whole grant. */
export const WHOLE_GRANT: ViewScope = Object.freeze({});

/**
 * The viewers of one caller under one policy. Each read names the view it is for, so that view's
 * `org_scope` narrows the caller's grant on every path that reaches the kernel.
 */
export interface Viewers {
  /** Drilldown-capable viewer of `view`. */
  viewerFor(view: ViewScope): ViewerContext;
  /** Viewer for analysis; real-name columns never enter aggregate results or `kernel_run`. */
  analysisFor(view: ViewScope): ViewerContext;
}

export function viewersOf(principal: Principal, policy: GovernancePolicy): Viewers {
  const viewerFor = (view: ViewScope) => principalToViewer(principal, policy, view);
  return { viewerFor, analysisFor: (view) => withoutDrilldown(viewerFor(view)) };
}

/** Every sensitivity domain the policy declares on a source or column. */
export function policySensitivities(policy: GovernancePolicy): string[] {
  const tags = Object.values(policy.sources).flatMap((s) => [
    ...s.sensitivity,
    ...Object.values(s.columns).flatMap((c) => c.sensitivity),
  ]);
  return [...new Set([...tags, ...Object.keys(policy.sensitivity_domains ?? {})])].sort();
}

export function grantableSensitivities(policy: GovernancePolicy): GrantableSensitivity[] {
  return policySensitivities(policy).map((id) => ({
    id,
    ...own(policy.sensitivity_domains ?? {}, id),
  }));
}

/**
 * The kernel viewer of `view` for an authenticated principal: its grant, narrowed by each clause of
 * the view's `org_scope`. A clause only ever adds a condition.
 */
export function principalToViewer(
  principal: Principal,
  policy: GovernancePolicy,
  view: ViewScope,
): ViewerContext {
  return {
    viewer_id: principal.userId,
    org_clauses: orgClauses(principal.orgScope, view.org_scope),
    capabilities: {
      pii_drilldown:
        principal.role === "admin" || (principal.role === "analyst" && principal.allowDrilldown),
      sensitivities:
        principal.role === "admin" ? policySensitivities(policy) : [...principal.sensitiveScopes],
    },
  };
}

/**
 * Governance as a viewer may see it, for discovery: a source vanishes when its policy cannot govern
 * it, its sensitivity is unauthorized or its implicit scan reads a column the viewer may not read;
 * columns of unauthorized sensitivity vanish. The catalog is never copied.
 */
export function policyForViewer(
  catalog: Catalog,
  policy: GovernancePolicy,
  viewer: ViewerContext,
): GovernancePolicy {
  const granted = new Set(viewer.capabilities.sensitivities);
  const allowed = (tags: readonly string[]) => tags.every((t) => granted.has(t));
  const sources = Object.entries(policy.sources).flatMap(([id, p]) => {
    const source = Object.hasOwn(catalog.sources, id) ? catalog.sources[id] : undefined;
    if (!source || !governs(source, p) || !allowed(p.sensitivity)) return [];
    const implicit = implicitScanColumns(
      { source, policy: p },
      { mode: "all_history" },
      rlsFor(viewer, source),
    );
    const readable = implicit.every((c) => {
      if (!Object.hasOwn(p.columns, c)) return false;
      const g = p.columns[c]!;
      return allowed(g.sensitivity) && (!g.pii || viewer.capabilities.pii_drilldown);
    });
    if (!readable) return [];
    const columns = Object.entries(p.columns).filter(([, c]) => allowed(c.sensitivity));
    const kept = new Set(columns.map(([name]) => name));
    const keep = (xs: readonly string[]) => xs.filter((k) => kept.has(k));
    return [
      [
        id,
        {
          ...p,
          public_group_keys: keep(p.public_group_keys),
          strict_slice_keys: keep(p.strict_slice_keys),
          strict_answer_keys: keep(p.strict_answer_keys),
          columns: Object.fromEntries(columns),
        },
      ] as const,
    ];
  });
  return { sources: Object.fromEntries(sources) };
}

/**
 * Checks a unit on its own for one viewer, from nothing but its definition: no clock, no argument
 * and none of the tests declared beside it has a say in who finds it or how it reads.
 */
export function checkStanding(
  unit: AnalysisUnit,
  registry: UnitResolver,
  catalog: Catalog,
  policy: GovernancePolicy,
  manifest: Publication,
  viewer: ViewerContext,
) {
  return checkDefinition({
    unit,
    catalog,
    policy,
    registry,
    viewer,
    manifest,
    require_aggregated: true,
  });
}

/**
 * A certified unit is listed exactly when its definition is admissible for the viewer: the checks
 * execution, cards and replays make too, less those that take a clock or an argument.
 */
export const unitVisibleToViewer = (...check: Parameters<typeof checkStanding>): boolean =>
  checkStanding(...check).ok;

const OrgClausesSchema = z.array(
  z.strictObject({ orgs: z.array(z.string()), dept_ids: z.array(z.string()) }),
);
const ViewerContextSchema: z.ZodType<ViewerContext> = z.strictObject({
  viewer_id: z.string(),
  org_clauses: OrgClausesSchema,
  capabilities: z.strictObject({
    pii_drilldown: z.boolean(),
    sensitivities: z.array(z.string()),
  }),
});

/**
 * All an account could do and read at one moment. What is written for an account under its role,
 * such as the evidence behind a certification, takes the role to read back, which a viewer lacks.
 */
export interface Grant {
  viewer_id: string;
  role: Role;
  org_clauses: OrgClause[];
  pii_drilldown: boolean;
  sensitivities: string[];
}
const GrantSchema: z.ZodType<Grant> = z.strictObject({
  viewer_id: z.string(),
  role: z.enum(["viewer", "analyst", "admin"]),
  org_clauses: OrgClausesSchema,
  pii_drilldown: z.boolean(),
  sensitivities: z.array(z.string()),
});

/** The whole grant of `principal` under `policy`. */
export function grantOf(principal: Principal, policy: GovernancePolicy): Grant {
  const { viewer_id, org_clauses, capabilities } = principalToViewer(
    principal,
    policy,
    WHOLE_GRANT,
  );
  return { viewer_id, role: principal.role, org_clauses, ...capabilities };
}

/** A persisted snapshot. Anything but the current shape is absent and so fails closed. */
function recorded<T>(schema: z.ZodType<T>, json: string): T | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  return schema.safeParse(raw).data;
}
export const recordedViewer = (json: string) => recorded(ViewerContextSchema, json);
export const recordedGrant = (json: string) => recorded(GrantSchema, json);

/** Every row `inner` admits is admitted by `outer`, decided on the grants alone. */
function clauseWithin(inner: OrgClause, outer: OrgClause): boolean {
  return (
    inner.orgs.every((o) => outer.orgs.includes(o)) &&
    inner.dept_ids.every((d) => outer.dept_ids.includes(d))
  );
}

/**
 * Whether each clause of `outer` contains some clause of `inner`, so that the conjunction of
 * `inner` is at least as narrow; a grant that cannot be proven contained fails closed.
 */
const clausesWithin = (inner: readonly OrgClause[], outer: readonly OrgClause[]): boolean =>
  outer.every((o) => inner.some((i) => clauseWithin(i, o)));

/** Everything `inner` grants of the organization, `outer` grants too. */
export const orgScopeWithin = (inner: OrgScope, outer: OrgScope): boolean =>
  clausesWithin(orgClauses(inner), orgClauses(outer));

type Reach = Pick<Grant, "org_clauses" | "pii_drilldown" | "sensitivities">;
/** `outer` reads everything `inner` does: sensitivities, real-name drilldown and org scope. */
const reaches = (outer: Reach, inner: Reach): boolean =>
  inner.sensitivities.every((t) => outer.sensitivities.includes(t)) &&
  (outer.pii_drilldown || !inner.pii_drilldown) &&
  clausesWithin(inner.org_clauses, outer.org_clauses);

const reachOf = ({ org_clauses, capabilities }: ViewerContext): Reach => ({
  org_clauses,
  ...capabilities,
});
/** `current` can see everything `recorded` could. */
export const viewerSubsumes = (current: ViewerContext, recorded: ViewerContext): boolean =>
  reaches(reachOf(current), reachOf(recorded));

const ROLE_RANK: Record<Role, number> = { viewer: 0, analyst: 1, admin: 2 };
/**
 * `current` is the account `recorded` was taken from, reads everything it could and still holds a
 * role that may do as much: a demoted administrator keeps nothing written as one, however wide the
 * data they may still read.
 */
export const grantSubsumes = (current: Grant, recorded: Grant): boolean =>
  current.viewer_id === recorded.viewer_id &&
  ROLE_RANK[current.role] >= ROLE_RANK[recorded.role] &&
  reaches(current, recorded);
