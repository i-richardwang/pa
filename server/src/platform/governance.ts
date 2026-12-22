import type { KernelOrgDirectoryView, ScopedOrgScope } from "@pa/kernel/protocol";
import type { Role } from "../protocol/accounts.ts";
import type { GrantableSensitivity } from "../protocol/workspace.ts";
import { ValidationError } from "./errors.ts";

type SensitiveDomain = GrantableSensitivity;

/**
 * Live governance vocabulary that account, grant and glossary services validate against,
 * independent of the analysis engine that declares it.
 */
export interface GovernanceDirectory {
  orgDirectory(): Promise<KernelOrgDirectoryView>;
  sensitiveDomains(): readonly SensitiveDomain[];
  /** Whether a business term may link `id`: a member visible to a viewer holding no grants. */
  hasPublicMember(id: string): boolean;
}

export function validateOrgSelection(scope: ScopedOrgScope, directory: KernelOrgDirectoryView) {
  const departments = new Set(directory.departments.map((d) => d.department_id));
  const organizations = new Set(directory.organizations);
  for (const id of scope.organizations ?? [])
    if (id === "*" || !organizations.has(id)) throw new ValidationError(`未知组织「${id}」`);
  for (const id of scope.department_ids ?? [])
    if (!departments.has(id)) throw new ValidationError(`未知部门 ID「${id}」`);
}

export function grantableBy(domain: SensitiveDomain, role: Role): boolean {
  return !domain.allowed_roles || domain.allowed_roles.includes(role);
}
