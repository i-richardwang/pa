import type { DuckDBInstance } from "@duckdb/node-api";
import {
  periodEndSql,
  quoteIdent,
  sourceRowsSql,
  type Catalog,
  type GovernancePolicy,
} from "@pa/kernel";
import type { KernelOrgDepartment, KernelOrgDirectoryView } from "@pa/kernel/protocol";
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
  const label = source.org_scope?.dept_label_column ?? "department_name";
  if (!label) return undefined;
  const column = source.columns[label];
  const governed = policy.sources[source.id]?.columns[label];
  return column?.scalar === "string" && governed && !governed.pii && !governed.sensitivity.length
    ? label
    : undefined;
}

/**
 * Organizations and departments observed in a publication's org-scoped sources, served as
 * per-principal directories that never reveal an organization or subtree outside the caller's
 * grant. An observation is visible exactly when row-level security would admit its rows.
 */
export class KernelOrgDirectory {
  /** Latest first. */
  private readonly observations: readonly Observation[];
  /**
   * Department id to its current path. Only a path ending in the department's own id qualifies:
   * selecting the department then grants exactly the subtree row-level security matches by segment.
   */
  private readonly currentPath: ReadonlyMap<string, string>;

  private constructor(observations: readonly Observation[]) {
    this.observations = [...observations].sort(
      (a, b) =>
        compare(b.last_seen, a.last_seen) ||
        compare(a.department_id_path ?? "", b.department_id_path ?? ""),
    );
    const current = new Map<string, string>();
    for (const o of this.observations)
      if (
        o.department_id &&
        o.department_id_path?.endsWith(`/${o.department_id}/`) &&
        !current.has(o.department_id)
      )
        current.set(o.department_id, o.department_id_path);
    this.currentPath = current;
  }

  static readonly empty = new KernelOrgDirectory([]);

  /** Reads distinct org scope keys from every source that declares `org_scope`. */
  static async load(
    instance: DuckDBInstance,
    catalog: Catalog,
    policy: GovernancePolicy,
  ): Promise<KernelOrgDirectory> {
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
      return new KernelOrgDirectory(observations);
    } finally {
      conn.closeSync();
    }
  }

  /**
   * The directory inside the principal's org grant, optionally limited to `sources` the caller may
   * read. `organizations` lists only whole organizations the caller holds; a department is listed
   * at its current path, and only while that current home is inside the grant.
   */
  visibleDirectory(principal: Principal, sources?: ReadonlySet<string>): KernelOrgDirectoryView {
    const clauses = orgClauses(principal);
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
      if (this.currentPath.get(o.department_id) !== o.department_id_path) continue;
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
}
