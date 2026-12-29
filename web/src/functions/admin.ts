import { EntityIdSchema, type KernelOrgDirectoryView } from "@pa/kernel/protocol";
import {
  type AccessPack,
  AccessPackDeleteInputSchema,
  AccessPackInputSchema,
  AccessPackUpdateInputSchema,
  type AdminUser,
  AdminUsersListQuerySchema,
  type ApiKey,
  type BusinessTerm,
  CreateApiKeyInputSchema,
  type CreatedApiKey,
  CreateUserInputSchema,
  type KernelAuditExport,
  type KernelAuditOverview,
  type LiveGovernanceInfo,
  TermInputSchema,
  TermRevisionInputSchema,
  TermUpdateInputSchema,
  UpdateUserAuthorizationInputSchema,
  UserPasswordSchema,
} from "@pa/server/console-protocol";
import { auditExportInput, auditOverviewInput } from "@pa/server/kernel";
import { getRequestHeaders } from "@tanstack/react-start/server";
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
  .validator(validate(UpdateUserAuthorizationInputSchema.extend({ id: EntityIdSchema })))
  .handler(async ({ data: { id, ...grant } }) => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.updateAuthorization(principal, id, grant, envelope);
  });

export const resetUserPasswordFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ password: UserPasswordSchema })))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.resetPassword(principal, data.id, data.password, envelope);
  });

export const revokeUserCredentialsFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.revokeCredentials(principal, data.id, envelope);
  });

export const setUserBannedFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ banned: z.boolean(), reason: z.string().max(500).optional() })))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.users.setBanned(principal, data.id, data.banned, data.reason, envelope);
  });

// Access packs & admin org directory -------------------------------------------------------------

export const listAccessPacksFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<AccessPack[]> => {
    const { runtime, principal } = await access("admin");
    return runtime.accessPacks.list(principal);
  });

export const createAccessPackFn = createServerFn({ method: "POST" })
  .validator(validate(AccessPackInputSchema))
  .handler(async ({ data }): Promise<AccessPack> => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.accessPacks.create(principal, data, envelope);
  });

export const updateAccessPackFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ patch: AccessPackUpdateInputSchema })))
  .handler(async ({ data }): Promise<AccessPack> => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.accessPacks.update(principal, data.id, data.patch, envelope);
  });

export const deleteAccessPackFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ revision: AccessPackDeleteInputSchema.shape.revision })))
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const { runtime, principal, envelope } = await access("admin");
    return runtime.accessPacks.delete(principal, data.id, { revision: data.revision }, envelope);
  });

/** Full live organization directory for admin member scope assignment regardless of admin packs. */
export const getAdminOrgDirectoryFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<KernelOrgDirectoryView> => {
    const { runtime } = await access("admin");
    return runtime.kernel.publications.adminOrgDirectory();
  });

// Governance and audit ---------------------------------------------------------------------------

/** Live governance and published catalog schema metadata as the admin reads them. */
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
  .validator(
    validate(
      byId.extend({
        archived: z.boolean(),
        revision: TermRevisionInputSchema.shape.revision,
      }),
    ),
  )
  .handler(async ({ data }): Promise<BusinessTerm> => {
    const { runtime, principal } = await access("admin");
    const input = { revision: data.revision };
    return data.archived
      ? runtime.terms.archive(principal, data.id, input)
      : runtime.terms.restore(principal, data.id, input);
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
    return runtime.keys.create(principal, data, { envelope, headers: getRequestHeaders() });
  });

export const revokeApiKeyFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return runtime.keys.revoke(principal, data.id, envelope);
  });
