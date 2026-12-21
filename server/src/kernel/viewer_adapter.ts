import type { GrantableSensitivity } from "@pa/kernel/protocol";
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
  type ParamType,
  type PublicationManifest,
  type UnitResolver,
  type ViewerContext,
} from "@pa/kernel";
import { orgGrant, pathCoveredByOrgs, type Principal } from "../platform/principal.ts";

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

/**
 * Maps an authenticated principal onto the kernel viewer. The query-level `orgFilter` only narrows
 * `orgScope`; `deptPathIndex` maps a department id to its canonical `/id1/id2/` subtree prefixes.
 */
export function principalToViewer(
  principal: Principal,
  policy: GovernancePolicy,
  deptPathIndex?: ReadonlyMap<string, string[]>,
  orgsByDeptPath?: ReadonlyMap<string, ReadonlySet<string>>,
): ViewerContext {
  const grant = orgGrant(principal, deptPathIndex, orgsByDeptPath);
  return {
    viewer_id: principal.userId,
    authorized_orgs: grant.all ? ["*"] : grant.orgs,
    authorized_dept_paths: grant.all ? [] : grant.paths,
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
  manifest: PublicationManifest,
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

const covers = (paths: string[], path: string) => paths.some((p) => path.startsWith(p));

/** `current` can see everything `recorded` could: org scope, sensitivities and real-name drilldown. */
export function viewerSubsumes(
  current: ViewerContext,
  recorded: ViewerContext,
  orgsByDeptPath?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const caps = current.capabilities;
  if (!recorded.capabilities.sensitivities.every((t) => caps.sensitivities.includes(t)))
    return false;
  if (recorded.capabilities.pii_drilldown && !caps.pii_drilldown) return false;
  if (current.authorized_orgs.includes("*")) return true;
  if (recorded.authorized_orgs.includes("*")) return false;
  const paths = current.authorized_dept_paths ?? [];
  return (
    recorded.authorized_orgs.every((o) => current.authorized_orgs.includes(o)) &&
    (recorded.authorized_dept_paths ?? []).every(
      (p) => covers(paths, p) || pathCoveredByOrgs(p, current.authorized_orgs, orgsByDeptPath),
    )
  );
}
