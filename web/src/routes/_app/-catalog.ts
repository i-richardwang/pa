import { catalogNavigation } from "#/shared/assets/units_model";
import type { QueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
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
  const router = useRouter();
  return useMemo(
    () =>
      catalogNavigation((href, metric) => {
        const source = router.state.resolvedLocation ?? router.state.location;
        // A glossary's referenced metric belongs to the glossary visit, not the dictionary.
        const exploreOrigin =
          source.pathname === "/units" && metric
            ? metric
            : { kind: "page" as const, href: source.href, fromCover: false };
        void navigate({
          href,
          state: href.startsWith("/explore?")
            ? { exploreOrigin, sourceVisit: source.state.__TSR_key }
            : undefined,
        });
      }),
    [navigate, router],
  );
}
