import { catalogNavigation } from "#/shared/assets/units_model";
import type { QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import type { UnitsNavigation, UnitsTab } from "#/features/units";
import {
  certifiedUnitsQueryOptions,
  personalMetricsQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";

export async function prefetchCatalog(
  client: QueryClient,
  tab: UnitsTab,
  linkedTerm?: string,
): Promise<void> {
  const units = () => client.prefetchQuery(certifiedUnitsQueryOptions);
  const sources = () => client.prefetchQuery(workspaceQueryOptions);
  const reads: Record<UnitsTab, () => Promise<void>[]> = {
    certified: () => [units(), sources()],
    personal: () => [client.prefetchQuery(personalMetricsQueryOptions), units()],
    terms: () => [client.prefetchQuery(visibleTermsQueryOptions), units(), sources()],
    sources: () => [sources()],
  };
  const loaded = Promise.all(reads[tab]());
  if (typeof document === "undefined" || linkedTerm) await loaded;
}

export function useCatalogNavigation(): UnitsNavigation {
  const navigate = useNavigate();
  return useMemo(() => catalogNavigation((href) => void navigate({ href })), [navigate]);
}
