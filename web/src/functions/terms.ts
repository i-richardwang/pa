import { createServerFn } from "@tanstack/react-start";
import { name, termCreateInputDto, termUpdateInputDto } from "@pa/semantic";
import { z } from "zod";
import { access } from "./access";
import { byId, validate } from "./inputs";

export const listTermsFn = createServerFn({ method: "GET" })
  .validator(
    validate(z.strictObject({ scope: z.enum(["catalog", "admin"]).optional() }).optional()),
  )
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return data?.scope === "admin"
      ? services.businessTerms.listAdmin(principal)
      : services.catalog.getCatalog(principal).business_terms;
  });

export const createTermFn = createServerFn({ method: "POST" })
  .validator(validate(termCreateInputDto))
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.businessTerms.create(principal, data);
  });

export const updateTermFn = createServerFn({ method: "POST" })
  .validator(validate(termUpdateInputDto.extend({ id: name })))
  .handler(async ({ data: { id, ...patch } }) => {
    const { services, principal } = await access("admin");
    return services.businessTerms.update(principal, id, patch);
  });

export const archiveTermFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.businessTerms.archive(principal, data.id);
  });

export const restoreTermFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.businessTerms.restore(principal, data.id);
  });
