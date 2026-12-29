import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { UnitsPage } from "#/features/units";
import { visibleTermsQueryOptions } from "#/queries";
import { continueVisit } from "#/shared/visit_history";
import { prefetchCatalog, useCatalogNavigation } from "./-catalog";

export const Route = createFileRoute("/_app/terms")({
  validateSearch: (search: Record<string, unknown>): { term?: string } => ({
    term: typeof search.term === "string" ? search.term : undefined,
  }),
  loaderDeps: ({ search }) => ({ term: search.term }),
  loader: async ({ context: { queryClient }, deps }) => {
    await prefetchCatalog(queryClient, "terms", deps.term);
    const terms = queryClient.getQueryData(visibleTermsQueryOptions.queryKey);
    return { term: terms?.find((term) => term.id === deps.term)?.name };
  },
  head: ({ loaderData }) => ({
    meta: [{ title: [loaderData?.term, "业务术语", "PA 人员分析"].filter(Boolean).join(" · ") }],
  }),
  component: TermsRoute,
});

function TermsRoute() {
  const { term } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <UnitsPage
      tab="terms"
      term={term}
      navigation={useCatalogNavigation()}
      onTabChange={() =>
        void navigate({ to: "/terms", search: {}, replace: true, state: continueVisit })
      }
    />
  );
}
