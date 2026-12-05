import { queryOptions } from "@tanstack/react-query";
import { getCatalogFn, listDimensionValuesFn } from "#/functions";
import { type DimensionValuesParams, queryKeys } from "./keys_factory";

export const catalogQueryOptions = queryOptions({
  queryKey: queryKeys.catalog,
  queryFn: ({ signal }) => getCatalogFn({ signal }),
  staleTime: 5 * 60_000,
});

export function dimensionValuesQueryOptions(params: DimensionValuesParams) {
  return queryOptions({
    queryKey: queryKeys.dimensionValues(params),
    queryFn: ({ signal }) => listDimensionValuesFn({ data: params, signal }),
  });
}
