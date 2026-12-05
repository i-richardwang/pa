import { requireReference, type SemanticCatalog } from "@pa/semantic";
import type { DuckDBConnection } from "@duckdb/node-api";
import {
  scopeColumns,
  scopeIncludes,
  type AuthorizedCatalog,
  type Principal,
} from "./access_control.ts";
import { bind, dimensionSql, ident, type Params } from "./sql_expressions.ts";

type OrganizationObservation = { datasetId: string; organization: string };
type DepartmentObservation = {
  datasetId: string;
  datasetOrder: number;
  organization: string | null;
  department_id: string;
  department_name: string | null;
  department_id_path: string;
  labels: string[] | null;
  cutoff: string;
};
type OrgDirectoryIndex = {
  organizations: OrganizationObservation[];
  departments: DepartmentObservation[];
};
type OrgDirectoryDepartment = {
  department_id: string;
  department_name: string;
  department_id_path: string;
  organization: string | null;
  parent_id: string | null;
  covered_by: string[];
};

export async function loadOrgDirectoryIndex(
  c: SemanticCatalog,
  files: Map<string, string>,
  conn: DuckDBConnection,
): Promise<OrgDirectoryIndex> {
  const orgParams: Params = [];
  const deptParams: Params = [];
  const orgSelects: string[] = [];
  const deptSelects: string[] = [];
  const tree = c.manifest.org_scope.department_tree;
  for (const [order, d] of [...c.datasets.values()].entries()) {
    const { organization, path } = scopeColumns(c, d);
    const file = requireReference(files, d.id);
    const org = `CAST(${organization} AS VARCHAR)`;
    const dataset = `${bind(orgParams, d.id)}::VARCHAR`;
    orgSelects.push(
      `SELECT DISTINCT ${dataset} AS datasetId, ${org} AS organization
       FROM read_parquet(${bind(orgParams, file)}) WHERE ${organization} IS NOT NULL`,
    );
    if (!tree || !path || !d.dimensions.some((dim) => dim.id === tree.id_dimension)) continue;
    const id = dimensionSql(d, tree.id_dimension);
    const name = d.dimensions.some((dim) => dim.id === tree.label_dimension)
      ? dimensionSql(d, tree.label_dimension)
      : "NULL";
    const labelPath = tree.label_path_column ? ident(tree.label_path_column) : "NULL";
    const period = ident(d.time_columns.period_month);
    const datasetId = bind(deptParams, d.id);
    deptSelects.push(
      `SELECT ${datasetId}::VARCHAR AS datasetId, ${order} AS datasetOrder, organization,
              department_id, department_id_path, latest.*, cutoff
       FROM (
         SELECT organization, department_id, department_id_path,
                arg_max(entry, (stamp, entry)) AS latest,
                strftime(max(stamp), '%Y-%m-%d %H:%M:%S.%n') AS cutoff
         FROM (
           SELECT ${org} AS organization, CAST(${id} AS VARCHAR) AS department_id,
                  ${ident(path)} AS department_id_path, ${period} AS stamp,
                  struct_pack(department_name := CAST(${name} AS VARCHAR),
                              labels := CAST(${labelPath} AS JSON)::VARCHAR[]) AS entry
           FROM read_parquet(${bind(deptParams, file)})
           WHERE ${id} IS NOT NULL AND ${period} IS NOT NULL AND ${ident(path)} IS NOT NULL
         )
         GROUP BY 1, 2, 3
       )`,
    );
  }
  const organizations = (
    await conn.runAndReadAll(orgSelects.join(" UNION ALL "), orgParams)
  ).getRowObjectsJson() as OrganizationObservation[];
  const departments = deptSelects.length
    ? ((
        await conn.runAndReadAll(
          `SELECT * FROM (${deptSelects.join(" UNION ALL ")})
           ORDER BY cutoff DESC, datasetOrder ASC, department_id ASC, department_id_path ASC, organization ASC NULLS LAST`,
          deptParams,
        )
      ).getRowObjectsJson() as DepartmentObservation[])
    : [];
  return { organizations, departments };
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const segmentsOf = (path: string) => path.slice(1, -1).split("/");

export function resolveOrgDirectory(
  index: OrgDirectoryIndex,
  auth: AuthorizedCatalog,
  principal: Principal,
) {
  const scope = principal.orgScope;
  const organizations = new Set(
    index.organizations
      .filter(
        (row) =>
          auth.visibleDatasets.has(row.datasetId) && scopeIncludes(scope, row.organization, null),
      )
      .map((row) => row.organization),
  );
  const observations = index.departments
    .filter(
      (row) =>
        auth.visibleDatasets.has(row.datasetId) &&
        scopeIncludes(scope, row.organization, row.department_id_path),
    )
    .map((row) => ({ ...row, segments: segmentsOf(row.department_id_path) }));

  type Node = OrgDirectoryDepartment & Pick<DepartmentObservation, "cutoff" | "datasetOrder">;
  const nodes = new Map<string, Node>();
  for (const [id, rows] of Map.groupBy(observations, (row) => row.department_id)) {
    const [latest] = rows;
    const coveredBy = new Set(latest.segments.slice(0, -1));
    coveredBy.delete(id);
    for (const row of rows.slice(1)) {
      const ancestors = new Set(row.segments.slice(0, -1));
      for (const ancestor of coveredBy) if (!ancestors.has(ancestor)) coveredBy.delete(ancestor);
    }
    const label = rows.reduce<string | null>(
      (found, row) =>
        found ?? row.department_name ?? row.labels?.[row.segments.lastIndexOf(id)] ?? null,
      null,
    );
    nodes.set(id, {
      department_id: id,
      department_name: label ?? id,
      department_id_path: latest.department_id_path,
      organization: latest.organization,
      parent_id: null,
      covered_by: [...coveredBy],
      cutoff: latest.cutoff,
      datasetOrder: latest.datasetOrder,
    });
  }

  const direct = new Set(nodes.keys());
  for (const row of observations) {
    if (row.organization !== null) organizations.add(row.organization);
    const ancestors = row.segments.slice(0, -1);
    let path = "/";
    for (const [i, id] of ancestors.entries()) {
      path += `${id}/`;
      if (direct.has(id)) continue;
      const prefix = ancestors.slice(0, i);
      const node = nodes.get(id);
      if (node) {
        if (node.organization !== row.organization) node.organization = null;
        if (node.department_name === id && row.labels?.[i]) node.department_name = row.labels[i];
        const current = new Set(prefix);
        node.covered_by = node.covered_by.filter((ancestor) => current.has(ancestor));
      } else {
        nodes.set(id, {
          department_id: id,
          department_name: row.labels?.[i] ?? id,
          department_id_path: path,
          organization: row.organization,
          parent_id: null,
          covered_by: [...new Set(prefix)],
          cutoff: row.cutoff,
          datasetOrder: row.datasetOrder,
        });
      }
    }
  }

  const ranked = [...nodes.values()].sort(
    (a, b) =>
      compare(b.cutoff, a.cutoff) ||
      a.datasetOrder - b.datasetOrder ||
      compare(a.department_id, b.department_id),
  );
  for (const node of ranked) {
    const ancestors = segmentsOf(node.department_id_path).slice(0, -1).reverse();
    node.parent_id =
      ancestors.find((id) => {
        let parent = nodes.get(id);
        if (!parent) return false;
        while (parent) {
          if (parent === node) return false;
          parent = parent.parent_id === null ? undefined : nodes.get(parent.parent_id);
        }
        return true;
      }) ?? null;
  }

  return {
    organizations: [...organizations].sort(compare),
    departments: ranked
      .map(({ cutoff, datasetOrder, ...node }) => node)
      .sort(
        (a, b) =>
          compare(a.department_id_path, b.department_id_path) ||
          compare(a.department_id, b.department_id),
      ),
  };
}
