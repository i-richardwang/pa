import type { DuckDBInstance } from "@duckdb/node-api";
import {
  periodEndSql,
  policySensitivities,
  quoteIdent,
  sourceRowsSql,
  type Catalog,
  type GovernancePolicy,
} from "@pa/kernel";
import type { KernelOrgDepartment, KernelOrgDirectoryView } from "@pa/kernel/protocol";
import {
  type AuthoritativeUnit,
  readAndValidateOrgDirectory,
  representedOrgKey,
} from "./org_directory_io.ts";
import { orgAdmits, orgClauses, type Principal } from "./principal.ts";

interface Observation {
  source: string;
  organization: string | null;
  department_id: string | null;
  department_id_path: string | null;
  department_name: string | null;
  last_seen: string;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

function publicLabel(
  source: Catalog["sources"][string],
  policy: GovernancePolicy,
): string | undefined {
  const label = source.org_scope?.dept_label_column;
  if (!label) return undefined;
  const column = source.columns[label];
  const governed = policy.sources[source.id]?.columns[label];
  return column?.scalar === "string" && governed && !governed.pii && !governed.sensitivity.length
    ? label
    : undefined;
}

/**
 * Organizations and departments of a publication — either from its authoritative `org_directory`
 * table or observed in its org-scoped sources — served as per-principal directories that never
 * reveal an organization, ancestor, archived node or sensitive unit outside the caller's grant.
 */
export class KernelOrgDirectory {
  /** Latest first (fallback observation mode). */
  private readonly observations: readonly Observation[];
  /** Non-null when loaded from `catalog.org_directory`. */
  private readonly units: readonly AuthoritativeUnit[] | null;
  /** Representative unit (preferring active over archived) for each `represents_org`. */
  private readonly representedByOrg: ReadonlyMap<string, AuthoritativeUnit>;
  /** Sensitivity domains known to the effective governing policy. */
  private readonly knownSensitivities: ReadonlySet<string>;

  private constructor(
    observations: readonly Observation[],
    units: readonly AuthoritativeUnit[] | null = null,
    knownSensitivities: ReadonlySet<string> = new Set(),
  ) {
    this.observations = [...observations].sort(
      (a, b) =>
        compare(b.last_seen, a.last_seen) ||
        compare(a.department_id_path ?? "", b.department_id_path ?? ""),
    );
    this.units = units;
    const representedByOrg = new Map<string, AuthoritativeUnit>();
    for (const u of units ?? []) {
      const repOrg = representedOrgKey(u);
      if (!repOrg) continue;
      const existing = representedByOrg.get(repOrg);
      if (!existing || (existing.status !== "active" && u.status === "active")) {
        representedByOrg.set(repOrg, u);
      }
    }
    this.representedByOrg = representedByOrg;
    this.knownSensitivities = knownSensitivities;
  }

  static readonly empty = new KernelOrgDirectory([]);

  /** Reads the authoritative `org_directory` when declared; otherwise scans org-scoped sources. */
  static async load(
    instance: DuckDBInstance,
    catalog: Catalog,
    policy: GovernancePolicy,
  ): Promise<KernelOrgDirectory> {
    const knownSensitivities = new Set(policySensitivities(policy));
    if (catalog.org_directory) {
      return KernelOrgDirectory.loadAuthoritative(
        instance,
        catalog.org_directory.table_ref,
        knownSensitivities,
      );
    }
    const scoped = Object.values(catalog.sources).filter((s) => s.org_scope);
    if (!scoped.length) return KernelOrgDirectory.empty;
    const conn = await instance.connect();
    try {
      const observations: Observation[] = [];
      for (const source of scoped) {
        const scope = source.org_scope!;
        const rows = sourceRowsSql(source);
        const col = (name: string | undefined) =>
          name ? `CAST(s.${quoteIdent(name)} AS VARCHAR)` : "NULL";
        const label = publicLabel(source, policy);
        const named = label && `s.${quoteIdent(label)}`;
        const time = `s.${quoteIdent(source.time_column)}`;
        const reader = await conn.runAndReadAll(
          `SELECT ${col(scope.org_column)} AS organization,
                  ${col(scope.dept_id_column)} AS department_id,
                  ${col(scope.dept_path_column)} AS department_id_path,
                  ${named ? `CAST(arg_max(${named}, ${time}) FILTER (WHERE ${named} IS NOT NULL) AS VARCHAR)` : "NULL"} AS department_name,
                  CAST(max(${periodEndSql(source.time_grain, time)}) AS VARCHAR) AS last_seen
           FROM ${rows.sql} GROUP BY ALL`,
          rows.params,
        );
        for (const row of reader.getRowObjectsJson()) {
          const observation: Observation = {
            source: source.id,
            organization: text(row.organization),
            department_id: text(row.department_id),
            department_id_path: text(row.department_id_path),
            department_name: text(row.department_name),
            last_seen: text(row.last_seen) ?? "",
          };
          if (!observation.department_id_path) observation.department_id = null;
          if (
            observation.organization ||
            observation.department_id ||
            observation.department_id_path
          )
            observations.push(observation);
        }
      }
      return new KernelOrgDirectory(observations, null);
    } finally {
      conn.closeSync();
    }
  }

  private static async loadAuthoritative(
    instance: DuckDBInstance,
    tableRef: string,
    knownSensitivities: ReadonlySet<string>,
  ): Promise<KernelOrgDirectory> {
    const conn = await instance.connect();
    try {
      const { units, issues } = await readAndValidateOrgDirectory(conn, tableRef, {
        knownSensitivities,
      });
      if (issues.length) {
        throw new Error(issues.map((i) => i.message).join("；"));
      }
      return new KernelOrgDirectory([], units, knownSensitivities);
    } finally {
      conn.closeSync();
    }
  }

  private admitsSensitivity(
    principal: Principal,
    sensitivity: string | null,
    sensitivities?: ReadonlySet<string>,
  ): boolean {
    if (!sensitivity) return true;
    if (!this.knownSensitivities.has(sensitivity)) return false;
    if (sensitivities !== undefined) return sensitivities.has(sensitivity);
    if (principal.role === "admin") return true;
    return principal.sensitiveScopes.includes(sensitivity);
  }

  /**
   * The directory inside the principal's org grant, optionally limited to `sources` the caller may
   * read (fallback mode) and `sensitivities` the caller holds (authoritative mode).
   */
  visibleDirectory(
    principal: Principal,
    sources?: ReadonlySet<string>,
    sensitivities?: ReadonlySet<string>,
  ): KernelOrgDirectoryView {
    if (this.units !== null) {
      return this.visibleAuthoritativeDirectory(principal, sensitivities);
    }
    const clauses = orgClauses(principal.orgScope);
    const seen = this.observations.filter(
      (o) =>
        (!sources || sources.has(o.source)) &&
        orgAdmits(clauses, o.organization, o.department_id_path),
    );
    const organizations = new Set(
      seen.flatMap((o) =>
        o.organization && clauses.every((c) => c.orgs.includes(o.organization!))
          ? [o.organization]
          : [],
      ),
    );
    const departments = new Map<string, KernelOrgDepartment>();
    for (const o of seen) {
      if (!o.department_id || !o.department_id_path) continue;
      const known = departments.get(o.department_id);
      if (known) {
        if (known.department_name === known.department_id && o.department_name)
          known.department_name = o.department_name;
        continue;
      }
      if (!o.department_id_path.endsWith(`/${o.department_id}/`)) continue;
      departments.set(o.department_id, {
        department_id: o.department_id,
        department_name: o.department_name ?? o.department_id,
        department_id_path: o.department_id_path,
        organization: o.organization,
        parent_id: null,
      });
    }
    const byPath = new Map([...departments.values()].map((d) => [d.department_id_path, d]));
    for (const d of departments.values()) {
      const segments = d.department_id_path.slice(1, -1).split("/");
      for (let n = segments.length - 1; n > 0 && d.parent_id === null; n--) {
        const parent = byPath.get(`/${segments.slice(0, n).join("/")}/`);
        if (parent && parent !== d) d.parent_id = parent.department_id;
      }
    }
    return {
      organizations: [...organizations].sort(compare),
      departments: [...departments.values()].sort(
        (a, b) =>
          compare(a.department_id_path, b.department_id_path) ||
          compare(a.department_id, b.department_id),
      ),
    };
  }

  private visibleAuthoritativeDirectory(
    principal: Principal,
    sensitivities?: ReadonlySet<string>,
  ): KernelOrgDirectoryView {
    const clauses = orgClauses(principal.orgScope);
    const visibleActive = this.units!.filter(
      (u) =>
        u.status === "active" &&
        this.admitsSensitivity(principal, u.sensitivity, sensitivities) &&
        orgAdmits(clauses, u.represents_org ?? u.organization, u.path),
    );

    const orgOrderFromRep = new Map<string, number>();
    const orgOrderFallback = new Map<string, number>();
    const organizations = new Set<string>();
    for (const u of visibleActive) {
      const org = u.represents_org ?? u.organization;
      if (!org || !clauses.every((c) => c.orgs.includes(org))) continue;
      const rep = this.representedByOrg.get(org);
      if (rep) {
        if (rep !== u) continue;
        organizations.add(org);
        const order = u.sort_order ?? Number.POSITIVE_INFINITY;
        orgOrderFromRep.set(
          org,
          Math.min(orgOrderFromRep.get(org) ?? Number.POSITIVE_INFINITY, order),
        );
      } else {
        organizations.add(org);
        const order = u.sort_order ?? Number.POSITIVE_INFINITY;
        orgOrderFallback.set(
          org,
          Math.min(orgOrderFallback.get(org) ?? Number.POSITIVE_INFINITY, order),
        );
      }
    }

    const visibleTree = new Map<string, AuthoritativeUnit>();
    for (const u of visibleActive) {
      if (u.path !== null) visibleTree.set(u.unit_id, u);
    }

    interface ProjectedNode {
      dept: KernelOrgDepartment;
      sort_order: number | null;
    }
    const childrenByParent = new Map<string | null, ProjectedNode[]>();

    for (const u of visibleTree.values()) {
      const visibleParent =
        u.parent_id !== null && visibleTree.has(u.parent_id) ? u.parent_id : null;
      // Walk contiguous visible ancestors so trimmed paths never leak invisible ancestor IDs.
      const segments: string[] = [];
      let cur: AuthoritativeUnit | undefined = u;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.unit_id)) {
        seen.add(cur.unit_id);
        segments.push(cur.unit_id);
        cur = cur.parent_id !== null ? visibleTree.get(cur.parent_id) : undefined;
      }
      segments.reverse();
      const trimmedPath = `/${segments.join("/")}/`;
      const org = u.organization ?? u.represents_org;
      const visibleOrg = org && organizations.has(org) ? org : null;
      const visibleRep =
        u.represents_org && organizations.has(u.represents_org) ? u.represents_org : undefined;
      const dept: KernelOrgDepartment = {
        department_id: u.unit_id,
        department_name: u.name,
        department_id_path: trimmedPath,
        organization: visibleOrg,
        parent_id: visibleParent,
        ...(u.tier_key !== null && { tier_key: u.tier_key }),
        ...(u.tier_label !== null && { tier_label: u.tier_label }),
        ...(visibleRep !== undefined && { represents_org: visibleRep }),
      };
      const siblings = childrenByParent.get(visibleParent);
      if (siblings) siblings.push({ dept, sort_order: u.sort_order });
      else childrenByParent.set(visibleParent, [{ dept, sort_order: u.sort_order }]);
    }

    const compareNodes = (a: ProjectedNode, b: ProjectedNode) => {
      const ao = a.sort_order ?? Number.POSITIVE_INFINITY;
      const bo = b.sort_order ?? Number.POSITIVE_INFINITY;
      if (ao !== bo) return ao - bo;
      return (
        compare(a.dept.department_id_path, b.dept.department_id_path) ||
        compare(a.dept.department_id, b.dept.department_id)
      );
    };
    for (const list of childrenByParent.values()) list.sort(compareNodes);

    const orderedDepartments: KernelOrgDepartment[] = [];
    const visit = (parentId: string | null) => {
      for (const node of childrenByParent.get(parentId) ?? []) {
        orderedDepartments.push(node.dept);
        visit(node.dept.department_id);
      }
    };
    visit(null);

    const orgOrder = (org: string) =>
      orgOrderFromRep.get(org) ?? orgOrderFallback.get(org) ?? Number.POSITIVE_INFINITY;
    const orderedOrganizations = [...organizations].sort(
      (a, b) => orgOrder(a) - orgOrder(b) || compare(a, b),
    );

    return {
      organizations: orderedOrganizations,
      departments: orderedDepartments,
    };
  }

  /**
   * Resolves display labels for requested department ids authorized for `principal`, including
   * archived units in authoritative mode so historical views and cards retain readable names
   * without leaking unauthorized or sensitive units.
   */
  resolveDepartmentLabels(
    principal: Principal,
    ids: Iterable<string>,
    sources?: ReadonlySet<string>,
    sensitivities?: ReadonlySet<string>,
  ): Record<string, string> {
    const requested = new Set(ids);
    if (!requested.size) return {};
    if (this.units === null) {
      const visible = this.visibleDirectory(principal, sources, sensitivities);
      return Object.fromEntries(
        visible.departments
          .filter((d) => requested.has(d.department_id) && d.department_name !== d.department_id)
          .map((d) => [d.department_id, d.department_name]),
      );
    }
    const clauses = orgClauses(principal.orgScope);
    const out: Record<string, string> = {};
    for (const u of this.units) {
      if (!requested.has(u.unit_id)) continue;
      if (!this.admitsSensitivity(principal, u.sensitivity, sensitivities)) continue;
      if (!orgAdmits(clauses, u.represents_org ?? u.organization, u.path)) continue;
      if (u.name !== u.unit_id) out[u.unit_id] = u.name;
    }
    return out;
  }
}
