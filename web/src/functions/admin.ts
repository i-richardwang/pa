import { createServerFn } from "@tanstack/react-start";
import {
  authorization,
  name,
  createUserInputDto,
  usageSummaryQuery,
  adminUsersListQuery,
} from "@pa/semantic";
import { z } from "zod";
import { access } from "./access";
import { byId, validate } from "./inputs";

export const getUsageSummaryFn = createServerFn({ method: "GET" })
  .validator(validate(usageSummaryQuery.optional()))
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return services.usage.summary(principal, data);
  });

export const listUsersFn = createServerFn({ method: "GET" })
  .validator(validate(adminUsersListQuery.optional()))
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
