// Live governance, orthogonal to the immutable physical catalog: kernel reads take physical facts
// from a `Catalog` and governance facts from a `GovernancePolicy`, where an absent column is revoked
// and public group keys never alter grain. A replay obeys the meet of its publication's policy and
// today's, never resurrecting revoked access nor rewriting its schema.

import {
  anonymousKey,
  entityKey,
  isPersonIdentity,
  orgColumns,
  type Catalog,
  type SourceSpec,
} from "./catalog.ts";
import type { ColumnSpec } from "./ir.ts";
import {
  sourcePolicyIssues,
  StructureSchema,
  type ColumnPolicy,
  type GovernancePolicy,
  type SourcePolicy,
} from "./policy_validate.ts";
import { own } from "../protocol/types.ts";

export {
  parsePolicy,
  sourcePolicyIssues,
  type ColumnPolicy,
  type GovernancePolicy,
  type PersonalIdentityPolicy,
  type SourcePolicy,
} from "./policy_validate.ts";

const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

/** Every sensitivity domain the policy declares on a source, column, or sensitivity_domains map. */
export function policySensitivities(policy: GovernancePolicy): string[] {
  const tags = Object.values(policy.sources).flatMap((s) => [
    ...s.sensitivity,
    ...Object.values(s.columns).flatMap((c) => c.sensitivity),
  ]);
  return sorted([...tags, ...Object.keys(policy.sensitivity_domains ?? {})]);
}

export const sameStructure = (a: SourcePolicy, b: SourcePolicy): boolean =>
  StructureSchema.keyof().options.every((f) => a[f] === b[f]);

/** Policy a column declares inline; every person-identity encoding normalizes to one form. */
function columnPolicy({ identity: id, pii, sensitivity }: ColumnSpec): ColumnPolicy {
  const base = { pii: !!pii, sensitivity: sorted(sensitivity ?? []) };
  if (!id || id.class === "anonymous_key" || !isPersonIdentity(id)) return base;
  const personal = { entity: id.entity, class: id.class, person_entity: true as const };
  return { ...base, personal_identity: personal };
}

/** Policy a catalog source declares inline; the single definition of its public and answer keys. */
export function sourcePolicy(s: SourceSpec): SourcePolicy {
  const strict = s.privacy_tier === "strict_anonymous";
  const slices = (s.safe_slice_dimensions ?? []).filter((c) => Object.hasOwn(s.columns, c));
  const orgCols = orgColumns(s.org_scope);
  const structural = new Set([s.time_column, ...slices, ...orgCols]);
  const answers = Object.entries(s.columns).filter(
    ([n, c]) => strict && !!c.quantity && !c.identity && !c.pii && !structural.has(n),
  );
  const [key, anonymous] = [entityKey(s), anonymousKey(s)];
  return {
    role: s.role,
    privacy_tier: s.privacy_tier,
    time_column: s.time_column,
    ...(key && { entity_key: key }),
    ...(anonymous && { anonymous_key: anonymous }),
    ...(s.org_scope && { org_column: s.org_scope.org_column }),
    ...(s.org_scope?.dept_path_column && { dept_path_column: s.org_scope.dept_path_column }),
    k_anonymity: s.k_anonymity ?? 0,
    sensitivity: sorted(s.sensitivity ?? []),
    public_group_keys: sorted([...orgCols, s.time_column, ...slices]),
    strict_slice_keys: strict ? sorted(slices) : [],
    strict_answer_keys: sorted(answers.map(([n]) => n)),
    columns: Object.fromEntries(Object.entries(s.columns).map(([n, c]) => [n, columnPolicy(c)])),
  };
}

export function extractPolicy(catalog: Catalog): GovernancePolicy {
  const sources = Object.entries(catalog.sources).map(([id, s]) => [id, sourcePolicy(s)]);
  return { sources: Object.fromEntries(sources) };
}

function sourceMeet(a: SourcePolicy, b: SourcePolicy): SourcePolicy {
  const columns = Object.entries(a.columns).flatMap(([name, c]) => {
    const d = own(b.columns, name);
    const [x, y] = [c.personal_identity, d?.personal_identity];
    if (!d) return [];
    const meet = { pii: c.pii || d.pii, sensitivity: sorted([...c.sensitivity, ...d.sensitivity]) };
    const personal = x ?? y;
    // Two classifications no single column can hold fail closed by dropping the column.
    if (x && y && (x.entity !== y.entity || x.class !== y.class)) return [];
    if (meet.pii && personal) return [];
    return [[name, personal ? { ...meet, personal_identity: personal } : meet] as const];
  });
  const kept = new Set(columns.map(([name]) => name));
  const both = (x: string[], y: string[]) => x.filter((k) => y.includes(k) && kept.has(k));
  return {
    ...a,
    privacy_tier: a.privacy_tier === "strict_anonymous" ? a.privacy_tier : b.privacy_tier,
    k_anonymity: Math.max(a.k_anonymity, b.k_anonymity),
    sensitivity: sorted([...a.sensitivity, ...b.sensitivity]),
    public_group_keys: both(a.public_group_keys, b.public_group_keys),
    strict_slice_keys: both(a.strict_slice_keys, b.strict_slice_keys),
    strict_answer_keys: both(a.strict_answer_keys, b.strict_answer_keys),
    columns: Object.fromEntries(columns),
  };
}

/** Greatest lower bound: a source survives only when both sides share structure and stay valid. */
export function policyMeet(a: GovernancePolicy, b: GovernancePolicy): GovernancePolicy {
  const sources = Object.entries(a.sources).flatMap(([id, x]) => {
    const y = own(b.sources, id);
    if (!y || !sameStructure(x, y)) return [];
    const met = sourceMeet(x, y);
    return sourcePolicyIssues(id, met).length === 0 ? [[id, met] as const] : [];
  });
  const domains = { ...a.sensitivity_domains, ...b.sensitivity_domains };
  return {
    ...(Object.keys(domains).length && { sensitivity_domains: domains }),
    sources: Object.fromEntries(sources),
  };
}
