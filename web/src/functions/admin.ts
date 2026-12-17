import {
  type AdminUser,
  AdminUsersListQuerySchema,
  type ApiKey,
  AuthorizationGrantSchema,
  type BusinessTerm,
  type CreatedApiKey,
  CreateApiKeyInputSchema,
  CreateUserInputSchema,
  EntityIdSchema,
  FeedbackListQuerySchema,
  type FeedbackPage,
  FeedbackResolveInputSchema,
  FeedbackSubmitInputSchema,
  type KernelAuditOverview,
  type LiveGovernanceInfo,
  type Role,
  TermCreateInputSchema,
  TermUpdateInputSchema,
} from "@pa/kernel/protocol";
import type { auditOverviewInput } from "@pa/server/kernel";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { access } from "./access";
import { byId, kernelInput, validate } from "./inputs";

export type AuditOverviewQuery = z.input<typeof auditOverviewInput>;
export type GrantableSensitivity = { id: string; allowed_roles?: Role[] };

// Users ------------------------------------------------------------------------------------------

export const listUsersFn = createServerFn({ method: "GET" })
  .validator(validate(AdminUsersListQuerySchema.optional()))
  .handler(async ({ data }) => {
    const { runtime, principal } = await access("admin");
    return runtime.users.list(principal, data);
  });

export const createUserFn = createServerFn({ method: "POST" })
  .validator(validate(CreateUserInputSchema))
  .handler(async ({ data }): Promise<AdminUser> => {
    const { runtime, principal } = await access("admin");
    return runtime.users.create(principal, data);
  });

export const updateUserAuthFn = createServerFn({ method: "POST" })
  .validator(validate(AuthorizationGrantSchema.extend({ id: EntityIdSchema })))
  .handler(async ({ data: { id, ...grant } }) => {
    const { runtime, principal } = await access("admin");
    return runtime.users.updateAuthorization(principal, id, grant);
  });

export const resetUserPasswordFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ password: CreateUserInputSchema.shape.password })))
  .handler(async ({ data }) => {
    const { runtime, principal } = await access("admin");
    return runtime.users.resetPassword(principal, data.id, data.password);
  });

export const setUserBannedFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ banned: z.boolean(), reason: z.string().max(500).optional() })))
  .handler(async ({ data }) => {
    const { runtime, principal } = await access("admin");
    return runtime.users.setBanned(principal, data.id, data.banned, data.reason);
  });

// Governance and audit ---------------------------------------------------------------------------

/** Live governance as the admin reads it, plus every domain the grant editor may assign. */
export const getGovernanceInfoFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<LiveGovernanceInfo & { grantable_sensitivities: GrantableSensitivity[] }> => {
    const { runtime, principal } = await access("admin");
    const info = await runtime.kernel.getLiveGovernanceInfo(principal);
    const domains = runtime.kernel.governance().sensitiveDomains();
    return {
      ...info,
      grantable_sensitivities: domains.map((domain) => ({
        id: domain.id,
        ...(domain.allowed_roles ? { allowed_roles: [...domain.allowed_roles] } : {}),
      })),
    };
  },
);

export const getAuditOverviewFn = createServerFn({ method: "GET" })
  .validator(kernelInput<AuditOverviewQuery | undefined>())
  .handler(async ({ data }): Promise<KernelAuditOverview> => {
    const { runtime, principal } = await access("admin");
    return runtime.kernel.getAuditOverview(principal, data);
  });

// Business terms ---------------------------------------------------------------------------------

export const listTermsFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<BusinessTerm[]> => {
    const { runtime, principal } = await access("admin");
    return runtime.terms.listAdmin(principal);
  },
);

export const createTermFn = createServerFn({ method: "POST" })
  .validator(validate(TermCreateInputSchema))
  .handler(async ({ data }): Promise<BusinessTerm> => {
    const { runtime, principal } = await access("admin");
    return runtime.terms.create(principal, data);
  });

export const updateTermFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ patch: TermUpdateInputSchema })))
  .handler(async ({ data }): Promise<BusinessTerm> => {
    const { runtime, principal } = await access("admin");
    return runtime.terms.update(principal, data.id, data.patch);
  });

export const setTermArchivedFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ archived: z.boolean() })))
  .handler(async ({ data }): Promise<BusinessTerm> => {
    const { runtime, principal } = await access("admin");
    return data.archived
      ? runtime.terms.archive(principal, data.id)
      : runtime.terms.restore(principal, data.id);
  });

// Feedback ---------------------------------------------------------------------------------------

export const submitFeedbackFn = createServerFn({ method: "POST" })
  .validator(validate(FeedbackSubmitInputSchema))
  .handler(async ({ data }) => {
    const { runtime, principal } = await access();
    return runtime.feedback.submit(principal, data);
  });

export const listFeedbackFn = createServerFn({ method: "GET" })
  .validator(validate(FeedbackListQuerySchema.optional()))
  .handler(async ({ data }): Promise<FeedbackPage> => {
    const { runtime, principal } = await access("admin");
    return runtime.feedback.listGrouped(principal, data);
  });

export const resolveFeedbackFn = createServerFn({ method: "POST" })
  .validator(validate(FeedbackResolveInputSchema.extend({ topic_key: EntityIdSchema })))
  .handler(async ({ data: { topic_key, ...resolution } }) => {
    const { runtime, principal } = await access("admin");
    return runtime.feedback.resolve(principal, topic_key, resolution);
  });

// API keys (every account manages its own) -------------------------------------------------------

export const listApiKeysFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<ApiKey[]> => {
    const { runtime, principal } = await access();
    return runtime.keys.list(principal);
  },
);

export const createApiKeyFn = createServerFn({ method: "POST" })
  .validator(validate(CreateApiKeyInputSchema))
  .handler(async ({ data }): Promise<CreatedApiKey> => {
    const { runtime, principal } = await access();
    return runtime.keys.create(principal, data);
  });

export const revokeApiKeyFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal } = await access();
    return runtime.keys.revoke(principal, data.id);
  });
