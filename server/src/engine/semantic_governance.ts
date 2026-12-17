import type { SemanticCatalog } from "@pa/semantic";
import type { GovernanceDirectory } from "../platform/governance.ts";

/** Governance vocabulary of a v2 semantic package: its sensitive domains and public members. */
export function semanticGovernance(catalog: SemanticCatalog): GovernanceDirectory {
  return {
    sensitiveDomains: () => catalog.policies.sensitive_domains,
    hasPublicMember(id) {
      const member = catalog.metrics.get(id) ?? catalog.dimensions.get(id);
      return member ? !member.internal : catalog.manifest.domains.some((d) => d.id === id);
    },
  };
}
