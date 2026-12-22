import { EntityIdSchema } from "@pa/kernel/protocol";
import type { SessionInfo } from "@pa/server/console-protocol";
import { NotFoundError, UnauthorizedError } from "@pa/server/errors";
import { getSharedRuntime } from "@pa/server/runtime";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { z } from "zod";
import { validate } from "./inputs";

export const getSessionFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<SessionInfo> => {
    const { auth, identity, kernel } = await getSharedRuntime();
    const principal = await identity.session(getRequestHeaders()).catch((error: unknown) => {
      if (error instanceof UnauthorizedError) return null;
      throw error;
    });
    const domains = principal
      ? kernel.catalog
          .governance()
          .sensitiveDomains()
          .filter((d) => principal.sensitiveScopes.includes(d.id))
      : [];
    const sensitivity_domain_meta = Object.fromEntries(
      domains.flatMap(({ id, title, description }) =>
        title ? [[id, { title, description }]] : [],
      ),
    );
    return {
      principal: principal ? { ...principal, sensitivity_domain_meta } : null,
      authenticated: !!auth && !!principal,
      authEnabled: !!auth,
    };
  });

export const getPublicOAuthClientFn = createServerFn({ method: "POST" })
  .validator(
    validate(z.strictObject({ client_id: EntityIdSchema, oauth_query: z.string().min(1) })),
  )
  .handler(async ({ data }) => {
    const { auth } = await getSharedRuntime();
    if (!auth) throw new NotFoundError("认证接口不可用");
    const client = await auth.api.getOAuthClientPublicPrelogin({
      body: data,
      headers: getRequestHeaders(),
    });
    return {
      client_id: client.client_id,
      client_name: client.client_name,
      client_uri: client.client_uri,
      logo_uri: client.logo_uri,
    };
  });
