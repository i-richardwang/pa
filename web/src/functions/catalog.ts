import { catalogDto, name, scalar, wave } from "@pa/semantic";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { access } from "./access";
import { validate } from "./inputs";

export const getCatalogFn = createServerFn({ method: "GET" }).handler(async () => {
  const { services, principal } = await access();
  return catalogDto.parse(services.catalog.getCatalog(principal));
});

export const listDimensionValuesFn = createServerFn({ method: "GET" })
  .validator(
    validate(
      z.strictObject({
        dimension: name,
        search: z.string().optional(),
        limit: z.int().min(1).max(200).default(200),
      }),
    ),
  )
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    const result = await services.catalog.listDimensionValues(
      principal,
      data.dimension,
      data.search,
    );
    return {
      values: z.array(z.union([scalar, wave])).parse(result.values.slice(0, data.limit)),
      truncated: result.truncated || result.values.length > data.limit,
      wave_field: result.wave_field,
    };
  });
