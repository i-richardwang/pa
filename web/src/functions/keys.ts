import { createServerFn } from "@tanstack/react-start";
import { createApiKeyInputDto } from "@pa/semantic";
import { access } from "./access";
import { byId, validate } from "./inputs";

export const listApiKeysFn = createServerFn({ method: "GET" }).handler(async () => {
  const { services, principal } = await access();
  return services.keys.list(principal);
});

export const createApiKeyFn = createServerFn({ method: "POST" })
  .validator(validate(createApiKeyInputDto))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.keys.create(principal, data);
  });

export const revokeApiKeyFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.keys.revoke(principal, data.id);
  });
