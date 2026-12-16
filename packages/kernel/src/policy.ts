// Historical-to-current catalog policy meet: replaying an older publication obeys the greatest lower
// bound of its own governance and today's, and never resurrects revoked access.
//
// Contract of `default_predicate` (P1): it is frozen vintage business inclusion logic (e.g.
// `employee_type = 'regular'`), not live access control. A pinned replay keeps the historical
// predicate, while every column it references still carries current security (PII, sensitivity,
// identity) through this meet, and `typeCheck` gates those implicit reads like explicit ones.
// Live governance is `org_scope`, `sensitivity`, `pii`, `identity`, `privacy_tier`, `k_anonymity`
// and `safe_slice_dimensions`.

import {
  defineCatalog,
  isPersonIdentity,
  orgColumns,
  type Catalog,
  type SourceSpec,
} from "./catalog.ts";
import type { ColumnSpec } from "./ir.ts";
import type { PrivacyTier, SourceRole } from "./types.ts";

export interface ColumnPolicy {
  readonly pii: boolean;
  readonly sensitivity: readonly string[];
  /** Personal identity role when the column identifies a person (`undefined` otherwise). */
  readonly personal_identity?: ColumnSpec["identity"];
}

export interface SourcePolicy {
  readonly role: SourceRole;
  readonly privacy_tier: PrivacyTier;
  readonly time_column: string;
  readonly org_column?: string;
  /** Physical grain column on `org_aggregate` sources (structural; never stripped by policy). */
  readonly org_grain_dept_id?: string;
  readonly dept_path_column?: string;
  readonly k_anonymity: number;
  readonly sensitivity: readonly string[];
  /** Publishable group keys: org-scope columns, the time column and safe slices. */
  readonly public_group_keys: readonly string[];
  /** Safe slice dimensions of a strict-anonymous source (`[]` otherwise). */
  readonly strict_slice_keys: readonly string[];
  /** Eligible answer columns of a strict-anonymous source (`[]` otherwise). */
  readonly strict_answer_keys: readonly string[];
  readonly columns: Readonly<Record<string, ColumnPolicy>>;
}

export interface GovernancePolicy {
  readonly sources: Readonly<Record<string, SourcePolicy>>;
}

const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

/** Fields a source must keep identical for any two of its policies to be comparable. */
const STRUCTURE = [
  "role",
  "time_column",
  "org_column",
  "org_grain_dept_id",
  "dept_path_column",
] as const;

const sameStructure = (a: SourcePolicy, b: SourcePolicy) => STRUCTURE.every((f) => a[f] === b[f]);

const sameIdentity = (a: ColumnSpec["identity"], b: ColumnSpec["identity"]) =>
  a?.entity === b?.entity && a?.class === b?.class;

/** Policy of one catalog source; the single definition of its public group and answer keys. */
export function sourcePolicy(s: SourceSpec): SourcePolicy {
  const has = (c: string) => Object.hasOwn(s.columns, c);
  const slices = (s.safe_slice_dimensions ?? []).filter(has);
  const orgCols = orgColumns(s.org_scope);
  const structural = new Set([s.time_column, ...slices, ...orgCols]);
  const columns = Object.entries(s.columns).map(([name, c]) => {
    const id = c.identity?.class === "anonymous_key" ? undefined : c.identity;
    const personal =
      id && isPersonIdentity(id)
        ? { entity: id.entity, class: id.class, person_entity: true as const }
        : undefined;
    return [
      name,
      {
        pii: !!c.pii,
        sensitivity: sorted(c.sensitivity ?? []),
        ...(personal && { personal_identity: personal }),
      },
    ] as const;
  });
  const answers =
    s.privacy_tier === "strict_anonymous"
      ? Object.entries(s.columns)
          .filter(([n, c]) => !!c.quantity && !c.identity && !c.pii && !structural.has(n))
          .map(([n]) => n)
      : [];
  return {
    role: s.role,
    time_column: s.time_column,
    ...(s.org_scope && { org_column: s.org_scope.org_column }),
    ...(s.role === "org_aggregate" &&
      s.org_scope?.dept_id_column && { org_grain_dept_id: s.org_scope.dept_id_column }),
    ...(s.org_scope?.dept_path_column && { dept_path_column: s.org_scope.dept_path_column }),
    privacy_tier: s.privacy_tier,
    k_anonymity: s.k_anonymity ?? 0,
    sensitivity: sorted(s.sensitivity ?? []),
    public_group_keys: sorted([...orgCols, s.time_column, ...slices].filter(has)),
    strict_slice_keys: s.privacy_tier === "strict_anonymous" ? sorted(slices) : [],
    strict_answer_keys: sorted(answers),
    columns: Object.fromEntries(columns),
  };
}

export function extractPolicy(catalog: Catalog): GovernancePolicy {
  const sources = Object.entries(catalog.sources).map(([id, s]) => [id, sourcePolicy(s)] as const);
  return { sources: Object.fromEntries(sources) };
}

function sourceMeet(a: SourcePolicy, b: SourcePolicy): SourcePolicy {
  const columns = Object.entries(a.columns).flatMap(([name, c]) => {
    const d = b.columns[name];
    if (!d) return [];
    const [idA, idB] = [c.personal_identity, d.personal_identity];
    // Incompatible personal identity classifications fail closed by dropping the column.
    if (idA && idB && !sameIdentity(idA, idB)) return [];
    const personal = idA ?? idB;
    const sensitivity = sorted([...c.sensitivity, ...d.sensitivity]);
    return [
      [
        name,
        { pii: c.pii || d.pii, sensitivity, ...(personal && { personal_identity: personal }) },
      ] as const,
    ];
  });
  const kept = new Set(columns.map(([name]) => name));
  const both = (x: readonly string[], y: readonly string[]) =>
    x.filter((k) => y.includes(k) && kept.has(k));
  const strict = a.privacy_tier === "strict_anonymous" || b.privacy_tier === "strict_anonymous";
  return {
    ...a,
    privacy_tier: strict ? "strict_anonymous" : "governed_business",
    k_anonymity: Math.max(a.k_anonymity, b.k_anonymity),
    sensitivity: sorted([...a.sensitivity, ...b.sensitivity]),
    public_group_keys: both(a.public_group_keys, b.public_group_keys),
    strict_slice_keys: both(a.strict_slice_keys, b.strict_slice_keys),
    strict_answer_keys: both(a.strict_answer_keys, b.strict_answer_keys),
    columns: Object.fromEntries(columns),
  };
}

/** Greatest lower bound: a source survives only when both sides hold it with the same structure. */
export function policyMeet(a: GovernancePolicy, b: GovernancePolicy): GovernancePolicy {
  const sources = Object.entries(a.sources).flatMap(([id, x]) => {
    const y = b.sources[id];
    return y && sameStructure(x, y) ? [[id, sourceMeet(x, y)] as const] : [];
  });
  return { sources: Object.fromEntries(sources) };
}

const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;

const samePolicy = (a: SourcePolicy, b: SourcePolicy) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** `s` restated under policy `p`, or `undefined` when the catalog schema cannot express `p` exactly. */
function projectSource(s: SourceSpec, p: SourcePolicy): SourceSpec | undefined {
  const answerSet = new Set(p.strict_answer_keys);
  const columns = Object.entries(s.columns).flatMap(([name, c]) => {
    const cp = p.columns[name];
    if (!cp) return [];
    const { pii: _pii, sensitivity: _sensitivity, quantity, identity, ...spec } = c;
    const keepQuantity =
      quantity && (p.privacy_tier !== "strict_anonymous" || answerSet.has(name))
        ? { quantity }
        : {};
    const nextIdentity = cp.personal_identity ?? identity;
    const sensitivity = cp.sensitivity.length ? { sensitivity: [...cp.sensitivity] } : {};
    return [
      [
        name,
        {
          ...spec,
          ...keepQuantity,
          ...(nextIdentity && { identity: nextIdentity }),
          ...(cp.pii && { pii: true }),
          ...sensitivity,
        },
      ] as const,
    ];
  });
  const deptId = s.org_scope?.dept_id_column;
  // Tightening policy must never shrink an `org_aggregate` source's physical unique key.
  if (s.role === "org_aggregate" && deptId && !p.public_group_keys.includes(deptId))
    return undefined;
  const orgScope = s.org_scope && {
    org_column: s.org_scope.org_column,
    ...(deptId && p.public_group_keys.includes(deptId) && { dept_id_column: deptId }),
    ...(s.org_scope.dept_path_column && { dept_path_column: s.org_scope.dept_path_column }),
    context_label: s.org_scope.context_label,
  };
  const structural = new Set([...orgColumns(orgScope), s.time_column]);
  const slices =
    p.privacy_tier === "strict_anonymous"
      ? p.strict_slice_keys
      : p.public_group_keys.filter((c) => !structural.has(c));
  const {
    safe_slice_dimensions: _slices,
    org_scope: _orgScope,
    k_anonymity: _k,
    sensitivity: _sensitivity,
    ...base
  } = s;
  const projected: SourceSpec = {
    ...base,
    privacy_tier: p.privacy_tier,
    ...(orgScope && { org_scope: orgScope }),
    ...(p.sensitivity.length && { sensitivity: [...p.sensitivity] }),
    ...(p.k_anonymity > 0 && { k_anonymity: p.k_anonymity }),
    ...(slices.length && { safe_slice_dimensions: [...slices] }),
    columns: Object.fromEntries(columns),
  };
  try {
    defineCatalog({ sources: { [s.id]: projected } });
  } catch {
    return undefined;
  }
  return samePolicy(sourcePolicy(projected), p) ? projected : undefined;
}

/**
 * Restates a historical catalog under `policy`, keeping its physical schema. A source whose
 * projection is invalid (pruned key, predicate or RLS column) or inexpressible is dropped.
 */
export function applyPolicy(historical: Catalog, policy: GovernancePolicy): Catalog {
  const sources = Object.entries(historical.sources).flatMap(([id, s]) => {
    const p = policy.sources[id];
    const projected = p && sameStructure(sourcePolicy(s), p) ? projectSource(s, p) : undefined;
    return projected ? [[id, projected] as const] : [];
  });
  return { sources: Object.fromEntries(sources) };
}
