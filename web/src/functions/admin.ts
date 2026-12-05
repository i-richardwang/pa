import { createServerFn } from "@tanstack/react-start";
import { authorization, name, createUserInputDto } from "@pa/semantic";
import { z } from "zod";
import { access } from "./access";
import { byId, validate } from "./inputs";

export const getUsageSummaryFn = createServerFn({ method: "GET" })
  .validator(
    validate(
      z
        .strictObject({
          days: z.int().min(1).max(365).optional(),
          search: z.string().optional(),
          user_id: name.optional(),
          capability: name.optional(),
        })
        .optional(),
    ),
  )
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.usage.summary(principal, data);
  });

export const listUsersFn = createServerFn({ method: "GET" })
  .validator(
    validate(
      z
        .strictObject({
          search: z.string().optional(),
          role: authorization.shape.role.optional(),
          sort: z.enum(["created_at", "name", "email", "role"]).optional(),
          order: z.enum(["asc", "desc"]).optional(),
          page: z.int().min(1).max(100000).optional(),
          page_size: z.int().min(1).max(200).optional(),
        })
        .optional(),
    ),
  )
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.users.list(principal, data);
  });

export const createUserFn = createServerFn({ method: "POST" })
  .validator(validate(createUserInputDto))
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.users.create(principal, data);
  });

export const updateUserAuthFn = createServerFn({ method: "POST" })
  .validator(validate(authorization.extend({ id: name })))
  .handler(async ({ data: { id, ...grant } }) => {
    const { services, principal } = await access("admin");
    return services.users.updateAuthorization(principal, id, grant);
  });

export const resetUserPasswordFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ password: createUserInputDto.shape.password })))
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.users.resetPassword(principal, data.id, data.password);
  });

export const setUserBannedFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ banned: z.boolean(), reason: z.string().optional() })))
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.users.setBanned(principal, data.id, data.banned, data.reason);
  });
