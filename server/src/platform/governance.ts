import type { KernelOrgDirectoryView, ScopedOrgScope } from "@pa/kernel/protocol";
import type { AdminCatalogSource } from "../protocol/workspace.ts";
import { ValidationError } from "./errors.ts";

/**
 * Live catalog metadata and full organization directory bound to a single publication snapshot so
 * grant and access-pack validation never mixes releases.
 */
export interface GovernanceSnapshot {
  readonly catalogSources: readonly AdminCatalogSource[];
  adminOrgDirectory(): KernelOrgDirectoryView;
  adminDepartmentLabels(ids: Iterable<string>): Record<string, string>;
}

/**
 * Live governance vocabulary that account, access-pack and glossary services validate against,
 * independent of the analysis engine that declares it.
 */
export interface GovernanceDirectory {
  /** Full organization directory of the live publication (for admin grant assignment). */
  adminOrgDirectory(): Promise<KernelOrgDirectoryView>;
  /** Full live catalog source/column metadata (no business row data), for admin pack config. */
  adminCatalogSources(): readonly AdminCatalogSource[];
  governanceSnapshot(): Promise<GovernanceSnapshot>;
  /** Whether a business term may link `id`: any published non-PII source, column or certified unit. */
  hasKnownMember(id: string): boolean;
}

export function validateOrgSelection(scope: ScopedOrgScope, directory: KernelOrgDirectoryView) {
  const deptById = new Map(directory.departments.map((d) => [d.department_id, d]));
  const organizations = new Set(directory.organizations);
  for (const id of scope.organizations ?? [])
    if (id === "*" || !organizations.has(id)) throw new ValidationError(`未知组织「${id}」`);
  for (const id of scope.department_ids ?? []) {
    const dept = deptById.get(id);
    if (!dept) throw new ValidationError(`未知部门 ID「${id}」`);
    if (dept.represents_org && organizations.has(dept.represents_org)) {
      throw new ValidationError(
        `「${dept.department_name}」为顶层组织节点，请通过 organizations 指定「${dept.represents_org}」`,
      );
    }
  }
}
