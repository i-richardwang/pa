import { z } from "zod";
import {
  own,
  governs,
  implicitScanColumns,
  rlsFor,
  typeCheck,
  watermarkDate,
  type AnalysisUnit,
  type Catalog,
  type GovernancePolicy,
  type OrgClause,
  type ParamType,
  type Publication,
  type UnitResolver,
  type ViewerContext,
} from "@pa/kernel";
import { orgClauses, type Principal } from "../platform/principal.ts";
import type { GrantableSensitivity } from "../protocol/workspace.ts";

export const withoutDrilldown = (viewer: ViewerContext): ViewerContext => ({
  ...viewer,
  capabilities: { ...viewer.capabilities, pii_drilldown: false },
});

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

/** Maps an authenticated principal onto the kernel viewer; request org filters only add clauses. */
export function principalToViewer(principal: Principal, policy: GovernancePolicy): ViewerContext {
  return {
    viewer_id: principal.userId,
    org_clauses: orgClauses(principal),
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
 * Required params without a value or default get typed placeholders; time placeholders sit at the
 * earliest watermark so state reads never pass their publication.
 */
export function sampleParams(
  unit: AnalysisUnit,
  given: Record<string, unknown>,
  manifest: Publication,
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
    dimensions: [],
  };
  return Object.fromEntries(
    unit.params.map((p) => [p.name, given[p.name] ?? p.default ?? placeholder[p.type]]),
  );
}

/**
 * A certified unit is listed exactly when the single admissibility boundary admits it for the
 * viewer: `typeCheck` with `require_aggregated`, the same gate as execution,
 * cards and replays.
 */
export function unitVisibleToViewer(
  unit: AnalysisUnit,
  registry: UnitResolver,
  catalog: Catalog,
  policy: GovernancePolicy,
  manifest: Publication,
  viewer: ViewerContext,
): boolean {
  const sample = unit.assertions?.[0] ?? unit.invariants?.[0];
  return typeCheck({
    unit,
    catalog,
    policy,
    registry,
    viewer,
    manifest,
    clock: sample?.clock ?? { kind: "latest" },
    params: sampleParams(unit, sample?.params ?? {}, manifest),
    require_aggregated: true,
  }).ok;
}

const ViewerContextSchema: z.ZodType<ViewerContext> = z.strictObject({
  viewer_id: z.string(),
  org_clauses: z.array(
    z.strictObject({
      orgs: z.array(z.string()),
      dept_ids: z.array(z.string()),
      dept_paths: z.array(z.string()).optional(),
    }),
  ),
  capabilities: z.strictObject({
    pii_drilldown: z.boolean(),
    sensitivities: z.array(z.string()),
  }),
});

/**
 * A persisted viewer snapshot, as JSON text or a decoded value. Anything but the current shape,
 * including snapshots recorded under an earlier org-grant model, is absent and so fails closed.
 */
export function recordedViewer(recorded: unknown): ViewerContext | undefined {
  let raw = recorded;
  if (typeof recorded === "string") {
    try {
      raw = JSON.parse(recorded);
    } catch {
      return undefined;
    }
  }
  const parsed = ViewerContextSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Every row `inner` admits is admitted by `outer`, decided on the grants alone. */
function clauseWithin(inner: OrgClause, outer: OrgClause): boolean {
  const prefixes = outer.dept_paths ?? [];
  return (
    inner.orgs.every((o) => outer.orgs.includes(o)) &&
    inner.dept_ids.every((d) => outer.dept_ids.includes(d)) &&
    (inner.dept_paths ?? []).every(
      (p) =>
        prefixes.some((q) => p.startsWith(q)) || outer.dept_ids.some((d) => p.includes(`/${d}/`)),
    )
  );
}

/**
 * `current` can see everything `recorded` could: sensitivities, real-name drilldown and org scope.
 * Org scope holds when each current clause contains some recorded clause, so the recorded
 * conjunction is at least as narrow; a grant that cannot be proven contained fails closed.
 */
export function viewerSubsumes(current: ViewerContext, recorded: ViewerContext): boolean {
  const caps = current.capabilities;
  if (!recorded.capabilities.sensitivities.every((t) => caps.sensitivities.includes(t)))
    return false;
  if (recorded.capabilities.pii_drilldown && !caps.pii_drilldown) return false;
  return current.org_clauses.every((outer) =>
    recorded.org_clauses.some((inner) => clauseWithin(inner, outer)),
  );
}

/** `current` is the account `recorded` was taken from and still sees everything it could. */
export function viewerCovers(current: ViewerContext, recorded: unknown): boolean {
  const viewer = recordedViewer(recorded);
  return (
    viewer !== undefined &&
    viewer.viewer_id === current.viewer_id &&
    viewerSubsumes(current, viewer)
  );
}
