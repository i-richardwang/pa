import type { KernelOrgDirectoryView, ScopedOrgScope } from "@pa/kernel/protocol";
import type { Role } from "../protocol/accounts.ts";
import type { GrantableSensitivity } from "../protocol/workspace.ts";
import { ValidationError } from "./errors.ts";

type SensitiveDomain = GrantableSensitivity;

/**
 * Sensitivity domains and organization directory bound to a single publication snapshot so
 * grant validation never mixes policy from one release with directory from another.
 */
export interface GovernanceSnapshot {
  readonly sensitiveDomains: readonly SensitiveDomain[];
  orgDirectory(sensitivities?: ReadonlySet<string>): KernelOrgDirectoryView;
}

/**
 * Live governance vocabulary that account, grant and glossary services validate against,
 * independent of the analysis engine that declares it.
 */
export interface GovernanceDirectory {
  /**
   * Organizations and departments visible under `sensitivities` (defaults to all policy
   * sensitivities when omitted, for admin checks).
   */
  orgDirectory(sensitivities?: ReadonlySet<string>): Promise<KernelOrgDirectoryView>;
  sensitiveDomains(): readonly SensitiveDomain[];
  governanceSnapshot(): Promise<GovernanceSnapshot>;
  /** Whether a business term may link `id`: a member visible to a viewer holding no grants. */
  hasPublicMember(id: string): boolean;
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

export function grantableBy(domain: SensitiveDomain, role: Role): boolean {
  return !domain.allowed_roles || domain.allowed_roles.includes(role);
}
