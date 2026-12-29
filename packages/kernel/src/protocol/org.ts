import { z } from "zod";

/** Organization narrowing and the directory it chooses from. */

export const MAX_ENTITY_ID_LENGTH = 300;
export const EntityIdSchema = z.string().trim().min(1).max(MAX_ENTITY_ID_LENGTH);
export const EntityIdsSchema = z.array(EntityIdSchema).max(500);

export const OrgSelectionSchema = z.strictObject({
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

export const OrgScopeLevelSchema = z.enum(["organization", "department"]);
export type OrgScopeLevel = z.infer<typeof OrgScopeLevelSchema>;
export const OrgScopeSourceSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  level: OrgScopeLevelSchema,
});
export type OrgScopeSource = z.infer<typeof OrgScopeSourceSchema>;

const StandaloneOrgSchema = z.strictObject({
  name: EntityIdSchema,
  label: z.string().min(1).optional(),
  sources: z.array(z.string().min(1)).min(1).optional(),
});
export type StandaloneOrg = z.infer<typeof StandaloneOrgSchema>;

export interface KernelOrgDirectoryView {
  standalone?: StandaloneOrg[];
  organizations: string[];
  departments: KernelOrgDepartment[];
}

export const KernelOrgDirectoryViewSchema: z.ZodType<KernelOrgDirectoryView> = z.strictObject({
  standalone: z.array(StandaloneOrgSchema).optional(),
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

export function orgSupportsDepartments(sources: readonly OrgScopeSource[]): boolean {
  return sources.every((source) => source.level === "department");
}

export function orgSupportsStandalone(
  item: { sources?: readonly string[] },
  sources: readonly OrgScopeSource[],
): boolean {
  const allowed = item.sources;
  return !allowed || sources.every((source) => allowed.includes(source.id));
}

/** Check an explicit filter against all participating sources. Grants are enforced separately. */
export function orgScopeIssue(
  selection: OrgSelection,
  sources: readonly OrgScopeSource[],
  directory: KernelOrgDirectoryView,
): string | undefined {
  if (selection.department_ids?.length && !orgSupportsDepartments(sources)) {
    const titles = sources.filter((s) => s.level === "organization").map((s) => s.title);
    return `「${titles.join("」、「")}」仅支持按组织筛选，无法按部门筛选`;
  }
  if (selection.organizations?.length && directory.standalone?.length) {
    const names = new Set(selection.organizations);
    for (const item of directory.standalone) {
      if (names.has(item.name) && !orgSupportsStandalone(item, sources)) {
        const titles = sources.filter((s) => !orgSupportsStandalone(item, [s])).map((s) => s.title);
        return `「${item.name}」不适用于「${titles.join("」、「")}」`;
      }
    }
  }
  return undefined;
}
