import { EntityIdSchema } from "@pa/kernel/protocol";
import {
  type AdminUser,
  AdminUsersListQuerySchema,
  type ApiKey,
  AuthorizationGrantSchema,
  type BusinessTerm,
  CreateApiKeyInputSchema,
  type CreatedApiKey,
  CreateUserInputSchema,
  type KernelAuditExport,
  type KernelAuditOverview,
  type LiveGovernanceInfo,
  TermInputSchema,
  TermUpdateInputSchema,
} from "@pa/server/console-protocol";
import { auditExportInput, auditOverviewInput } from "@pa/server/kernel";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { access } from "./access";
import { byId, validate, type Wire, wire } from "./inputs";

export type AuditOverviewQuery = z.input<typeof auditOverviewInput>;
export type AuditExportQuery = z.input<typeof auditExportInput>;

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
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.create(principal, data, envelope);
  });

export const updateUserAuthFn = createServerFn({ method: "POST" })
  .validator(validate(AuthorizationGrantSchema.extend({ id: EntityIdSchema })))
  .handler(async ({ data: { id, ...grant } }) => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.updateAuthorization(principal, id, grant, envelope);
  });

export const resetUserPasswordFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ password: CreateUserInputSchema.shape.password })))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.resetPassword(principal, data.id, data.password, envelope);
  });

export const setUserBannedFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ banned: z.boolean(), reason: z.string().max(500).optional() })))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.setBanned(principal, data.id, data.banned, data.reason, envelope);
  });

// Governance and audit ---------------------------------------------------------------------------

/** Live governance as the admin reads it, plus every domain the grant editor may assign. */
export const getGovernanceInfoFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<LiveGovernanceInfo> => {
    const { runtime, principal } = await access("admin");
    return runtime.kernel.catalog.getLiveGovernanceInfo(principal);
  });

export const getAuditOverviewFn = createServerFn({ method: "GET" })
  .validator(validate(auditOverviewInput.optional()))
  .handler(async ({ data }): Promise<Wire<KernelAuditOverview>> => {
    const { runtime, principal } = await access("admin");
    return wire(runtime.kernel.audit.getAuditOverview(principal, data));
  });

/** Audit entries of the current filter for CSV export: one bounded read, never paged. */
export const exportAuditEntriesFn = createServerFn({ method: "GET" })
  .validator(validate(auditExportInput.optional()))
  .handler(async ({ data }): Promise<Wire<KernelAuditExport>> => {
    const { runtime, principal, envelope } = await access("admin");
    return wire(await runtime.kernel.audit.exportAuditEntries(principal, data, envelope));
  });

// Business terms ---------------------------------------------------------------------------------

export const listTermsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<BusinessTerm[]> => {
    const { runtime, principal } = await access("admin");
    return runtime.terms.listAdmin(principal);
  });

export const createTermFn = createServerFn({ method: "POST" })
  .validator(validate(TermInputSchema))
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

// API keys (every account manages its own) -------------------------------------------------------

export const listApiKeysFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<ApiKey[]> => {
    const { runtime, principal } = await access();
    return runtime.keys.list(principal);
  });

export const createApiKeyFn = createServerFn({ method: "POST" })
  .validator(validate(CreateApiKeyInputSchema))
  .handler(async ({ data }): Promise<CreatedApiKey> => {
    const { runtime, principal, envelope } = await access();
    return runtime.keys.create(principal, data, envelope);
  });

export const revokeApiKeyFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return runtime.keys.revoke(principal, data.id, envelope);
  });
