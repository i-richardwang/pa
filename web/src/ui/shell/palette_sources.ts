import type { BoardDto, CatalogDto, QueryRunListItemDto, ReportDto } from "@pa/semantic";
import { queryRunTitle } from "#/lib/query_history";
import type { PaletteSources } from "./palette_item";

export function buildPaletteSources({
  catalog,
  boards,
  reports,
  analyses,
  catalogFailed,
  isLoading,
}: {
  catalog?: CatalogDto;
  boards?: BoardDto[];
  reports?: ReportDto[];
  analyses?: QueryRunListItemDto[];
  catalogFailed: boolean;
  isLoading: boolean;
}): PaletteSources {
  const catalogPlaceholder = catalogFailed ? [] : null;
  return {
    boards: boards?.map((board) => ({ id: board.id, name: board.name })) ?? null,
    reports: reports?.map((report) => ({ id: report.id, name: report.name })) ?? null,
    analyses:
      analyses?.map((run) => ({
        id: run.run_id,
        title: queryRunTitle(run.query, run.title, catalog),
      })) ?? null,
    measures:
      catalog?.measures.map((measure) => ({
        id: measure.id,
        title: measure.title,
      })) ?? catalogPlaceholder,
    dimensions:
      catalog?.dimensions.map((dimension) => ({
        id: dimension.id,
        title: dimension.title,
      })) ?? catalogPlaceholder,
    metricDomains:
      catalog?.domains.map((domain) => ({
        id: domain.id,
        title: domain.title,
        synonyms: [...new Set([...(domain.synonyms ?? []), domain.description].filter(Boolean))],
      })) ?? catalogPlaceholder,
    businessTerms:
      catalog?.business_terms.map((term) => ({
        id: term.id,
        canonicalTerm: term.name,
        aliases: term.aliases,
        definition: term.definition,
      })) ?? catalogPlaceholder,
    isLoading,
  };
}
