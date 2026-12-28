import type { DuckDBConnection } from "@duckdb/node-api";
import { inspectPhysicalColumns, mapDuckDbType, PHYSICAL_SCALAR, quoteIdent } from "@pa/kernel";
import { IDENT_RE, MAX_ENTITY_ID_LENGTH } from "@pa/kernel/protocol";

export interface AuthoritativeUnit {
  unit_id: string;
  name: string;
  parent_id: string | null;
  path: string | null;
  organization: string | null;
  tier_key: string | null;
  tier_label: string | null;
  represents_org: string | null;
  required_source: string | null;
  applicable_sources: readonly string[] | null;
  sort_order: number | null;
  status: "active" | "archived";
  selectable: boolean;
}

/**
 * Top-level organization represented by an authoritative unit: explicit `represents_org`, or
 * `organization` for a pathless standalone organization node (`path === null`).
 */
export const representedOrgKey = (
  u: Pick<AuthoritativeUnit, "represents_org" | "path" | "organization">,
): string | null => u.represents_org ?? (u.path === null ? u.organization : null);

export interface OrgDirectoryIssue {
  message: string;
  suggestion: string;
}

const ORG_DIR_REQUIRED_STRINGS = ["unit_id", "name", "status"] as const;
const ORG_DIR_OPTIONAL_STRINGS = [
  "parent_id",
  "path",
  "organization",
  "tier_key",
  "tier_label",
  "represents_org",
  "required_source",
  "applicable_sources",
] as const;

const optText = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

function parseApplicableSources(raw: string, known?: ReadonlySet<string>): string[] | null {
  let ids: unknown;
  try {
    ids = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.some((id) => typeof id !== "string" || !IDENT_RE.test(id) || (known && !known.has(id))) ||
    new Set(ids).size !== ids.length
  )
    return null;
  return ids;
}

const previewId = (value: string) => (value.length > 32 ? `${value.slice(0, 32)}…` : value);

/**
 * Inspects, reads and validates an authoritative `org_directory` table or Parquet file.
 * Uses the kernel's raw physical column inspector (`parquet_schema` for Parquet) so
 * case-colliding columns cannot be hidden by DuckDB's automatic rename aliases.
 */
export async function readAndValidateOrgDirectory(
  conn: DuckDBConnection,
  tableRef: string,
  options: { knownSources?: ReadonlySet<string> } = {},
): Promise<{ units: AuthoritativeUnit[]; issues: OrgDirectoryIssue[] }> {
  const issues: OrgDirectoryIssue[] = [];
  const fail = (message: string, suggestion: string) => issues.push({ message, suggestion });

  const actual = await inspectPhysicalColumns(conn, tableRef);

  let schemaOk = true;
  for (const hits of actual.values()) {
    if (hits.length > 1) {
      schemaOk = false;
      fail(
        `组织目录存在大小写不敏感的重名列（${hits.map((h) => h.name).join("、")}）`,
        "清理重复列名",
      );
    }
  }

  const colNames = new Map<string, string>();
  const checkCol = (col: string, expected: "string" | "number" | "boolean", required: boolean) => {
    const hits = actual.get(col) ?? [];
    if (!hits.length) {
      if (required) {
        schemaOk = false;
        fail(`组织目录缺少必填列「${col}」`, `在组织目录表中补齐 ${col} 列`);
      }
      return;
    }
    if (hits.length > 1) return;
    const { name, type } = hits[0]!;
    const physical = mapDuckDbType(type);
    if (!physical || PHYSICAL_SCALAR[physical] !== expected) {
      schemaOk = false;
      const label = { string: "字符串", number: "数值", boolean: "布尔" }[expected];
      const target = { string: "VARCHAR", number: "整数或数值", boolean: "BOOLEAN" }[expected];
      fail(
        `组织目录列「${col}」须为${label}类型，实际为 ${type}`,
        `将 ${col} 修正为 ${target} 类型`,
      );
      return;
    }
    colNames.set(col, name);
  };

  for (const col of ORG_DIR_REQUIRED_STRINGS) checkCol(col, "string", true);
  for (const col of ORG_DIR_OPTIONAL_STRINGS) checkCol(col, "string", false);
  checkCol("sort_order", "number", false);
  checkCol("selectable", "boolean", false);

  const isParquet = tableRef.endsWith(".parquet");
  const from = isParquet ? "read_parquet($1)" : tableRef.split(".").map(quoteIdent).join(".");
  const params = isParquet ? [tableRef] : [];

  const legacySensitivity = actual.get("sensitivity");
  if (legacySensitivity?.length === 1) {
    const legacyCol = legacySensitivity[0]!.name;
    const legacyReader = await conn.runAndReadAll(
      `SELECT count(*) AS n FROM ${from} WHERE ${quoteIdent(legacyCol)} IS NOT NULL AND trim(CAST(${quoteIdent(legacyCol)} AS VARCHAR)) <> ''`,
      params,
    );
    const legacyCount = Number(legacyReader.getRowObjectsJson()[0]?.n ?? 0);
    if (legacyCount > 0) {
      schemaOk = false;
      fail(
        `组织目录包含不兼容的敏感度列「${legacyCol}」（${legacyCount} 行非空），与当前数据权限包治理模型不兼容，拒绝加载以防受控节点泄露`,
        "将组织目录中的 sensitivity 迁移为 required_source 并移除该列后重新发布",
      );
    }
  }

  if (!schemaOk) return { units: [], issues };
  const selectCol = (col: string, cast: string) => {
    const name = colNames.get(col);
    return name ? `CAST(${quoteIdent(name)} AS ${cast}) AS ${quoteIdent(col)}` : `NULL AS ${col}`;
  };
  const reader = await conn.runAndReadAll(
    `SELECT ${[
      ...ORG_DIR_REQUIRED_STRINGS.map((c) => selectCol(c, "VARCHAR")),
      ...ORG_DIR_OPTIONAL_STRINGS.map((c) => selectCol(c, "VARCHAR")),
      selectCol("sort_order", "DOUBLE"),
      colNames.has("selectable") ? selectCol("selectable", "BOOLEAN") : "TRUE AS selectable",
    ].join(", ")} FROM ${from}`,
    params,
  );
  const rows = reader.getRowObjectsJson();

  const units: AuthoritativeUnit[] = [];
  const byId = new Map<string, AuthoritativeUnit>();
  const invalidParentRefs = new Set<string>();
  const activeRepresentsOrg = new Map<string, string>();

  const validateOptionalIdent = (
    field: "parent_id" | "organization" | "represents_org",
    value: string | null,
    label: string,
  ): boolean => {
    if (value === null) return true;
    if (value !== value.trim()) {
      fail(
        `组织单元${label}的 ${field}「${previewId(value)}」不能包含首尾空白`,
        `移除 ${field} 首尾空白`,
      );
      return false;
    }
    if (value.length > MAX_ENTITY_ID_LENGTH) {
      fail(
        `组织单元${label}的 ${field}「${previewId(value)}」长度超过 ${MAX_ENTITY_ID_LENGTH} 字符上限`,
        `将 ${field} 缩短至 ${MAX_ENTITY_ID_LENGTH} 字符以内`,
      );
      return false;
    }
    if (field === "parent_id" && value.includes("/")) {
      fail(
        `组织单元${label}的 parent_id「${previewId(value)}」不能包含「/」`,
        "移除 parent_id 中的斜杠",
      );
      return false;
    }
    if ((field === "organization" || field === "represents_org") && value === "*") {
      fail(`组织单元${label}的 ${field} 不能为「*」`, `为 ${field} 提供合法的组织名称`);
      return false;
    }
    return true;
  };

  for (const [idx, row] of rows.entries()) {
    const rawId = typeof row.unit_id === "string" ? row.unit_id : null;
    const label = rawId?.trim() ? `「${previewId(rawId)}」` : `第 ${idx + 1} 行`;
    let idValid = true;
    if (!rawId?.trim()) {
      idValid = false;
      fail(`第 ${idx + 1} 行 unit_id 不能为空`, "为每个组织单元提供唯一非空 unit_id");
    } else if (rawId !== rawId.trim()) {
      idValid = false;
      fail(`组织单元「${previewId(rawId)}」的 unit_id 不能包含首尾空白`, "移除 unit_id 首尾空白");
    } else if (rawId.length > MAX_ENTITY_ID_LENGTH) {
      idValid = false;
      fail(
        `组织单元「${previewId(rawId)}」的 unit_id 长度超过 ${MAX_ENTITY_ID_LENGTH} 字符上限`,
        `将 unit_id 缩短至 ${MAX_ENTITY_ID_LENGTH} 字符以内`,
      );
    } else if (rawId.includes("/")) {
      idValid = false;
      fail(`组织单元「${rawId}」的 unit_id 不能包含「/」`, "移除 unit_id 中的斜杠");
    } else if (byId.has(rawId)) {
      idValid = false;
      fail(`组织单元 unit_id「${rawId}」重复`, "确保每个组织单元的 unit_id 全局唯一");
    }

    const rawName = typeof row.name === "string" ? row.name : null;
    let nameValid = true;
    if (!rawName?.trim()) {
      nameValid = false;
      fail(`组织单元${label}的 name 不能为空`, "为每个组织单元提供非空展示名称");
    } else if (rawName !== rawName.trim()) {
      nameValid = false;
      fail(`组织单元${label}的 name 不能包含首尾空白`, "移除 name 首尾空白");
    }

    const status = row.status === "active" || row.status === "archived" ? row.status : null;
    if (!status) {
      fail(
        `组织单元${label}的 status「${String(row.status)}」不合法，仅允许 active 或 archived`,
        "将 status 修正为 active 或 archived",
      );
    }

    if (typeof row.selectable !== "boolean") {
      fail(
        `组织单元${label}的 selectable 不能为空`,
        "明确指定 TRUE 或 FALSE，或省略整列以允许选择现行节点",
      );
    }
    let sort_order: number | null = null;
    if (row.sort_order !== null && row.sort_order !== undefined) {
      const n = Number(row.sort_order);
      if (!Number.isFinite(n)) {
        fail(`组织单元${label}的 sort_order 不是有效有限数值`, "修正 sort_order 为有限数值或置空");
      } else {
        sort_order = n;
      }
    }

    const parent_id = optText(row.parent_id);
    const path = optText(row.path);
    const organization = optText(row.organization);
    const tier_key = optText(row.tier_key);
    const tier_label = optText(row.tier_label);
    const represents_org = optText(row.represents_org);
    const required_source = optText(row.required_source);

    const parentValid = validateOptionalIdent("parent_id", parent_id, label);
    validateOptionalIdent("organization", organization, label);
    validateOptionalIdent("represents_org", represents_org, label);

    if (tier_key !== null && tier_key !== tier_key.trim()) {
      fail(`组织单元${label}的 tier_key 不能包含首尾空白`, "移除 tier_key 首尾空白");
    }
    if (tier_label !== null && tier_label !== tier_label.trim()) {
      fail(`组织单元${label}的 tier_label 不能包含首尾空白`, "移除 tier_label 首尾空白");
    }
    if (required_source !== null) {
      if (required_source !== required_source.trim()) {
        fail(
          `组织单元${label}的 required_source 不能包含首尾空白`,
          "移除 required_source 首尾空白",
        );
      } else if (options.knownSources && !options.knownSources.has(required_source)) {
        fail(
          `组织单元${label}的 required_source「${required_source}」不在目录数据源中`,
          "将 required_source 修正为 catalog 中已声明的数据源 id",
        );
      }
    }

    let applicable_sources: string[] | null = null;
    if (typeof row.applicable_sources === "string") {
      applicable_sources = parseApplicableSources(row.applicable_sources, options.knownSources);
      if (path !== null) {
        fail(
          `组织单元${label}的 applicable_sources 仅适用于树外对象`,
          "将树节点的 applicable_sources 置空",
        );
      } else if (!applicable_sources) {
        fail(
          `组织单元${label}的 applicable_sources 必须为非空、无重复的已声明数据源 ID 数组`,
          "用 JSON 字符串数组声明适用数据源，无限制时置为 NULL",
        );
      }
    }

    if (represents_org && organization && represents_org !== organization) {
      fail(
        `组织单元${label}的 represents_org「${represents_org}」与 organization「${organization}」矛盾`,
        "使 represents_org 与 organization 保持一致",
      );
    }

    const repOrg = representedOrgKey({ represents_org, path, organization });
    if (idValid && status === "active" && repOrg) {
      const existing = activeRepresentsOrg.get(repOrg);
      if (existing) {
        fail(
          `多个现行（active）组织单元同时声明 represents_org「${repOrg}」：${existing} 与 ${rawId}`,
          "同一顶层组织在 active 节点中最多只能由一个节点代表（含 path 为空的树外独立组织）",
        );
      } else {
        activeRepresentsOrg.set(repOrg, rawId!);
      }
    }

    if (idValid && status) {
      if (!parentValid) invalidParentRefs.add(rawId!);
      const parsed: AuthoritativeUnit = {
        unit_id: rawId!,
        name: nameValid ? rawName! : rawId!,
        parent_id,
        path,
        organization,
        tier_key,
        tier_label,
        represents_org,
        required_source,
        applicable_sources,
        sort_order,
        status,
        selectable: row.selectable === true,
      };
      byId.set(rawId!, parsed);
      units.push(parsed);
    }
  }

  for (const u of byId.values()) {
    if (u.parent_id !== null && !invalidParentRefs.has(u.unit_id) && !byId.has(u.parent_id)) {
      fail(
        `组织单元「${u.unit_id}」的 parent_id「${u.parent_id}」不存在`,
        "确保所有非空 parent_id 指向已声明的 unit_id",
      );
    }
  }

  const visitState = new Map<string, 1 | 2>();
  const reportedCycles = new Set<string>();
  const canonicalPath = new Map<string, string | null>();
  const businessRoot = new Map<string, string>();
  const resolveCanonical = (id: string, stack: string[]): string | null => {
    if (canonicalPath.has(id)) return canonicalPath.get(id)!;
    if (visitState.get(id) === 1) {
      const start = stack.indexOf(id);
      const cycle = [...stack.slice(start), id];
      const key = [...new Set(cycle)].sort().join(",");
      if (!reportedCycles.has(key)) {
        reportedCycles.add(key);
        fail(`组织目录父子关系存在环：${cycle.join(" -> ")}`, "修正 parent_id 使其构成严格无环树");
      }
      return null;
    }
    visitState.set(id, 1);
    const u = byId.get(id)!;
    let computed: string | null;
    if (u.parent_id === null) {
      computed = `/${u.unit_id}/`;
    } else if (!byId.has(u.parent_id)) {
      computed = null;
    } else {
      const parentPath = resolveCanonical(u.parent_id, [...stack, id]);
      computed = parentPath === null ? null : `${parentPath}${u.unit_id}/`;
    }
    const inherited = u.parent_id && businessRoot.get(u.parent_id);
    const root = inherited || (u.status === "active" && u.represents_org);
    if (root && computed && u.path) businessRoot.set(id, root);
    if (inherited && u.status === "active" && u.path) {
      if (u.represents_org) {
        fail(
          `现行组织「${u.represents_org}」不能嵌套在现行组织「${inherited}」下`,
          "将各业务组织声明为独立范围",
        );
      } else if (u.organization !== inherited) {
        fail(
          `组织单元「${id}」的 organization 与所属组织「${inherited}」不一致`,
          "为现行部门声明所属业务组织",
        );
      }
    }
    visitState.set(id, 2);
    canonicalPath.set(id, computed);
    return computed;
  };
  for (const id of byId.keys()) resolveCanonical(id, []);

  for (const u of byId.values()) {
    if (u.path !== null) {
      if (u.parent_id !== null) {
        const parent = byId.get(u.parent_id);
        if (parent && parent.path === null) {
          fail(
            `组织单元「${u.unit_id}」的上级「${u.parent_id}」未声明 path，不能作为树节点的父级`,
            "为父节点补齐规范 path 或移除该父子关系",
          );
          continue;
        }
      }
      const expected = canonicalPath.get(u.unit_id);
      if (expected !== null && expected !== undefined && u.path !== expected) {
        fail(
          `组织单元「${u.unit_id}」的 path「${u.path}」与 parent_id 推导路径「${expected}」不一致`,
          "保持 path 严格等于沿 parent_id 推导出的 /<root_id>/.../<unit_id>/",
        );
      }
    } else {
      if (u.parent_id !== null) {
        fail(
          `组织单元「${u.unit_id}」未声明 path 时不能声明 parent_id「${u.parent_id}」`,
          "树外独立节点须同时置空 path 与 parent_id，或补齐规范 path",
        );
      }
      if (u.represents_org === null && u.organization === null) {
        fail(
          `树外组织单元「${u.unit_id}」缺少 represents_org 或 organization`,
          "为树外独立组织节点声明 represents_org 或 organization",
        );
      }
    }
  }

  return { units: issues.length ? [] : units, issues };
}
