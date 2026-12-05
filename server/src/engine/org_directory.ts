import type { DuckDBConnection } from "@duckdb/node-api";
import type { SemanticCatalog } from "@pa/semantic";
import { scopeColumns } from "./access_control.ts";
import { bind, dimensionSql, ident, type Params } from "./sql_expressions.ts";

type Department = {
  department_id: string;
  department_name: string | null;
  department_id_path: string | null;
  organization: string | null;
};

export async function loadOrgDirectory(
  c: SemanticCatalog,
  files: Map<string, string>,
  conn: DuckDBConnection,
) {
  const orgParams: Params = [],
    deptParams: Params = [];
  const orgSelects: string[] = [],
    deptSelects: string[] = [];
  const tree = c.manifest.org_scope.department_tree;
  for (const d of c.datasets.values()) {
    const { organization, path } = scopeColumns(c, d);
    const file = files.get(d.id)!;
    orgSelects.push(
      `SELECT DISTINCT ${organization} AS organization FROM read_parquet(${bind(orgParams, file)})`,
    );
    if (!tree || !path || !d.dimensions.some((dim) => dim.id === tree.id_dimension)) continue;
    const name = d.dimensions.some((dim) => dim.id === tree.label_dimension)
      ? dimensionSql(d, tree.label_dimension)
      : "NULL";
    deptSelects.push(`SELECT CAST(${dimensionSql(d, tree.id_dimension)} AS VARCHAR) AS department_id,
      ${ident(d.time_columns.period_month)} AS period_month, {
        'organization': ${organization}, 'department_name': CAST(${name} AS VARCHAR),
        'department_id_path': ${ident(path)}, 'labels': ${tree.label_path_column ? ident(tree.label_path_column) : "NULL"}
      } AS entry FROM read_parquet(${bind(deptParams, file)})`);
  }
  const organizations = (
    await conn.runAndReadAll(
      `SELECT DISTINCT organization FROM (${orgSelects.join(" UNION ALL ")}) WHERE organization IS NOT NULL ORDER BY organization`,
      orgParams,
    )
  )
    .getRowObjectsJson()
    .flatMap((r) => (typeof r.organization === "string" ? [r.organization] : []));
  const departments = new Map<string, Department>();
  const direct = new Set<string>();
  const ancestorOrgs = new Map<string, Set<string | null>>();
  const pathNames = new Map<string, string>();
  if (deptSelects.length) {
    const rows = (
      await conn.runAndReadAll(
        `SELECT department_id, latest.* FROM (
         SELECT department_id, arg_max(entry, (period_month, entry)) AS latest, max(period_month) AS cutoff
         FROM (${deptSelects.join(" UNION ALL ")})
         WHERE department_id IS NOT NULL AND period_month IS NOT NULL AND entry.department_id_path IS NOT NULL
         GROUP BY department_id
       ) ORDER BY cutoff DESC, department_id`,
        deptParams,
      )
    ).getRowObjectsJson() as (Department & { labels: string | null })[];
    // A direct observation owns its path. A missing ancestor takes its newest descendant's prefix
    // and keeps an organization only when all observed descendants share that organization.
    for (const { labels: json, ...row } of rows) {
      direct.add(row.department_id);
      departments.set(row.department_id, row);
      const segments = row.department_id_path?.split("/").filter(Boolean) ?? [];
      const labels: unknown = json == null ? undefined : JSON.parse(json);
      if (
        labels !== undefined &&
        (!Array.isArray(labels) ||
          labels.length !== segments.length ||
          !labels.every((name) => typeof name === "string"))
      )
        throw new Error(`Invalid department label path: ${row.department_id}`);
      let path = "/";
      for (const [i, id] of segments.entries()) {
        path += `${id}/`;
        if (Array.isArray(labels) && !pathNames.has(id)) pathNames.set(id, labels[i]);
        if (!direct.has(id)) {
          let orgs = ancestorOrgs.get(id);
          if (!orgs) {
            orgs = new Set();
            ancestorOrgs.set(id, orgs);
          }
          orgs.add(row.organization);
        }
        if (!departments.has(id))
          departments.set(id, {
            department_id: id,
            department_name: null,
            department_id_path: path,
            organization: row.organization,
          });
      }
    }
    for (const [id, orgs] of ancestorOrgs) {
      if (direct.has(id)) continue;
      const node = departments.get(id);
      if (node) node.organization = orgs.size === 1 ? ([...orgs][0] ?? null) : null;
    }
  }
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    organizations,
    departments: [...departments.values()]
      .map((d) => ({
        ...d,
        department_name: d.department_name ?? pathNames.get(d.department_id) ?? d.department_id,
      }))
      .sort(
        (a, b) =>
          compare(a.department_id_path ?? "", b.department_id_path ?? "") ||
          compare(a.department_id, b.department_id),
      ),
  };
}
