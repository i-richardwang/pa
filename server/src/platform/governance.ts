import type { Role } from "@pa/kernel/protocol";

/** A grantable sensitivity domain; `allowed_roles` absent means every role may hold it. */
export interface SensitiveDomain {
  id: string;
  allowed_roles?: readonly Role[];
}

/**
 * Live governance vocabulary that account, grant and glossary services validate against,
 * independent of the analysis engine that declares it.
 */
export interface GovernanceDirectory {
  sensitiveDomains(): readonly SensitiveDomain[];
  /** Whether a business term may link `id`: a member visible to a viewer holding no grants. */
  hasPublicMember(id: string): boolean;
}

export function grantableBy(domain: SensitiveDomain, role: Role): boolean {
  return !domain.allowed_roles || domain.allowed_roles.includes(role);
}
