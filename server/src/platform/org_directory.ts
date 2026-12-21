import type { DuckDBInstance } from "@duckdb/node-api";
import { quoteIdent, tableSql, type Catalog, type GovernancePolicy } from "@pa/kernel";
import type { KernelOrgDepartment, KernelOrgDirectoryView } from "@pa/kernel/protocol";
import { grantCovers, orgGrant, type Principal } from "./principal.ts";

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
 * Organizations and departments observed in a publication's org-scoped sources. It serves the
 * department-id-to-path index that org grants resolve through, and per-principal directories that
 * never reveal an organization or subtree outside the caller's grant.
 */
export class KernelOrgDirectory {
  /** Department grants resolve only to the most recently observed canonical path. */
  readonly deptPathIndex: ReadonlyMap<string, string[]>;
  /** Canonical `/id1/id2/` path to every organization observed within its subtree (empty string marks null). */
  readonly orgsByDeptPath: ReadonlyMap<string, ReadonlySet<string>>;
  private readonly observations: readonly Observation[];

  private constructor(observations: readonly Observation[]) {
    this.observations = observations;
    const paths = new Map<string, string[]>();
    const pathOrgs = new Map<string, Set<string>>();
    for (const o of [...observations].sort(
      (a, b) =>
        compare(b.last_seen, a.last_seen) ||
        compare(a.department_id_path ?? "", b.department_id_path ?? ""),
    )) {
      if (
        o.department_id &&
        o.department_id_path &&
        /^\/(?:[^/]+\/)+$/.test(o.department_id_path) &&
        !paths.has(o.department_id)
      )
        paths.set(o.department_id, [o.department_id_path]);
      if (o.department_id_path?.startsWith("/")) {
        const org = o.organization ?? "";
        const path = o.department_id_path;
        // Record every `/…/` prefix so `orgsByDeptPath.get(prefix)` matches DuckDB `starts_with`
        // exactly, even when a row carries a malformed path or null organization/department_id.
        for (let i = 1; i < path.length; i++) {
          if (path[i] === "/") {
            const prefix = path.slice(0, i + 1);
            pathOrgs.set(prefix, (pathOrgs.get(prefix) ?? new Set()).add(org));
          }
        }
      }
    }
    this.deptPathIndex = paths;
    this.orgsByDeptPath = pathOrgs;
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
        const params: string[] = [];
        const table = tableSql(source.table_ref, (path) => `$${params.push(path)}`);
        const col = (name: string | undefined) =>
          name ? `CAST(${quoteIdent(name)} AS VARCHAR)` : "NULL";
        const label = publicLabel(source, policy);
        const time = quoteIdent(source.time_column);
        const reader = await conn.runAndReadAll(
          `SELECT ${col(scope.org_column)} AS organization,
                  ${col(scope.dept_id_column)} AS department_id,
                  ${col(scope.dept_path_column)} AS department_id_path,
                  ${label ? `CAST(arg_max(${quoteIdent(label)}, ${time}) FILTER (WHERE ${quoteIdent(label)} IS NOT NULL) AS VARCHAR)` : "NULL"} AS department_name,
                  CAST(max(${time}) AS VARCHAR) AS last_seen
           FROM ${table} GROUP BY ALL`,
          params,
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
   * read. A department appears when its organization or path is granted, the same rule row-level
   * security applies; `organizations` lists only whole organizations the caller holds.
   */
  visibleDirectory(principal: Principal, sources?: ReadonlySet<string>): KernelOrgDirectoryView {
    const grant = orgGrant(principal, this.deptPathIndex, this.orgsByDeptPath);
    const seen = this.observations.filter(
      (o) =>
        (!sources || sources.has(o.source)) &&
        grantCovers(grant, o.organization, o.department_id_path),
    );
    const organizations = new Set(
      seen.flatMap((o) =>
        o.organization && (grant.all || grant.orgs.includes(o.organization))
          ? [o.organization]
          : [],
      ),
    );
    const latestFirst = seen
      .filter(
        (o) =>
          o.department_id && this.deptPathIndex.get(o.department_id)?.[0] === o.department_id_path,
      )
      .sort(
        (a, b) =>
          compare(b.last_seen, a.last_seen) ||
          compare(a.department_id_path!, b.department_id_path!),
      );
    const departments = new Map<string, KernelOrgDepartment>();
    for (const o of latestFirst) {
      const known = departments.get(o.department_id!);
      if (known) {
        if (known.department_name === known.department_id && o.department_name)
          known.department_name = o.department_name;
        continue;
      }
      departments.set(o.department_id!, {
        department_id: o.department_id!,
        department_name: o.department_name ?? o.department_id!,
        department_id_path: o.department_id_path!,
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
