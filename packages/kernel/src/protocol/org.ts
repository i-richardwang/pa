import { z } from "zod";

/** Organization narrowing and the directory it chooses from. */

export const MAX_ENTITY_ID_LENGTH = 300;
export const EntityIdSchema = z.string().trim().min(1).max(MAX_ENTITY_ID_LENGTH);
export const EntityIdsSchema = z.array(EntityIdSchema).max(500);

const OrgSelectionSchema = z.strictObject({
  organizations: EntityIdsSchema.optional(),
  department_ids: z
    .array(
      EntityIdSchema.refine((v) => !v.includes("/"), "部门 ID 不能包含「/」，请传入单个部门 ID"),
    )
    .max(500)
    .optional(),
});
export type OrgSelection = z.infer<typeof OrgSelectionSchema>;

/** One layer of organization narrowing: a row passes when any organization or department it names admits it. */
export const ScopedOrgScopeSchema = OrgSelectionSchema.extend({ kind: z.literal("scoped") });
export type ScopedOrgScope = z.infer<typeof ScopedOrgScopeSchema>;
export const OrgScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  ScopedOrgScopeSchema,
]);
export type OrgScope = z.infer<typeof OrgScopeSchema>;

/** Organizations and departments one caller may see; labels never widen its grant. */
export interface KernelOrgDepartment {
  department_id: string;
  department_name: string;
  department_id_path: string;
  organization: string | null;
  /** Nearest visible department whose path is a proper prefix of this one's. */
  parent_id: string | null;
  tier_key?: string;
  tier_label?: string;
  /** Top-level organization this tree node represents, when the node itself is an org root. */
  represents_org?: string;
}

export interface KernelOrgDirectoryView {
  organizations: string[];
  departments: KernelOrgDepartment[];
}

export const KernelOrgDirectoryViewSchema: z.ZodType<KernelOrgDirectoryView> = z.strictObject({
  organizations: z.array(z.string()),
  departments: z.array(
    z.strictObject({
      department_id: z.string(),
      department_name: z.string(),
      department_id_path: z.string(),
      organization: z.string().nullable(),
      parent_id: z.string().nullable(),
      tier_key: z.string().min(1).optional(),
      tier_label: z.string().min(1).optional(),
      represents_org: z.string().min(1).optional(),
    }),
  ),
});
