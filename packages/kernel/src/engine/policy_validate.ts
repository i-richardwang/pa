// Standalone governance policy schemas and role/referential invariant validation.

import { z } from "zod";
import { expandColumnSets, ROLES_WITH_ENTITY } from "./catalog.ts";
import { IDENT_RE } from "../protocol/schema_primitives.ts";
import {
  diagnostic,
  KernelError,
  own,
  PRIVACY_TIERS,
  SOURCE_ROLES,
  type KernelDiagnostic,
} from "../protocol/types.ts";

const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();
const ident = z.string().regex(IDENT_RE);
const names = z.array(ident).transform(sorted);
const tags = z.array(z.string().min(1)).transform(sorted);

const PersonalIdentitySchema = z.strictObject({
  entity: ident,
  class: z.enum(["entity_key", "reference_key"]),
  person_entity: z.literal(true),
});
const ColumnPolicySchema = z.strictObject({
  pii: z.boolean(),
  sensitivity: tags,
  personal_identity: PersonalIdentitySchema.optional(),
});
/** Physical fields a policy must share with the catalog source it governs. */
export const StructureSchema = z.strictObject({
  role: z.enum(SOURCE_ROLES),
  time_column: ident,
  entity_key: ident.optional(),
  anonymous_key: ident.optional(),
  org_column: ident.optional(),
  dept_path_column: ident.optional(),
});
const SourcePolicySchema = StructureSchema.extend({
  privacy_tier: z.enum(PRIVACY_TIERS),
  k_anonymity: z.number().int().min(0),
  sensitivity: tags,
  public_group_keys: names,
  strict_slice_keys: names,
  strict_answer_keys: names,
  columns: z.record(ident, ColumnPolicySchema),
});
const GovernancePolicySchema = z.strictObject({
  sensitivity_domains: z
    .record(
      z.string().min(1),
      z.strictObject({
        title: z.string().trim().min(1),
        description: z.string().trim().min(1).optional(),
      }),
    )
    .optional(),
  sources: z.record(ident, SourcePolicySchema),
});

export type PersonalIdentityPolicy = z.output<typeof PersonalIdentitySchema>;
export type ColumnPolicy = z.output<typeof ColumnPolicySchema>;
export type SourcePolicy = z.output<typeof SourcePolicySchema>;
export type GovernancePolicy = z.output<typeof GovernancePolicySchema>;

/** Role and referential invariants every standalone, met or bound `SourcePolicy` must obey. */
export function sourcePolicyIssues(id: string, p: SourcePolicy): KernelDiagnostic[] {
  const out: KernelDiagnostic[] = [];
  const fail = (message: string) =>
    out.push(diagnostic("CATALOG_INVALID", "", `治理策略「${id}」${message}`, "修正治理策略"));
  const refs = [
    p.time_column,
    p.entity_key,
    p.anonymous_key,
    p.org_column,
    p.dept_path_column,
    ...p.public_group_keys,
    ...p.strict_slice_keys,
    ...p.strict_answer_keys,
  ];
  for (const c of refs)
    if (c !== undefined && !Object.hasOwn(p.columns, c)) fail(`引用了未声明的列「${c}」`);
  if ((p.privacy_tier === "strict_anonymous") !== (p.role === "anonymous_survey"))
    fail("的隐私级别 strict_anonymous 只能且必须用于 anonymous_survey 角色");
  if (ROLES_WITH_ENTITY.has(p.role) && !p.entity_key)
    fail(`（${p.role}）必须声明主体键 entity_key`);
  if (p.role === "anonymous_survey" && p.entity_key) fail("是匿名问卷，不得声明主体键 entity_key");
  if (p.role === "entity_survival" && (p.org_column || p.dept_path_column))
    fail("是全局存续流，不得声明组织范围列");
  if (p.role !== "entity_survival" && !p.org_column)
    fail(`（${p.role}）必须声明组织范围列 org_column`);
  for (const [name, col] of Object.entries(p.columns)) {
    // Only the source's physical subject key may carry `entity_key`; policies may only classify other columns as `reference_key`.
    if (col.personal_identity?.class === "entity_key" && name !== p.entity_key)
      fail(`的列「${name}」不是主体键，不得声明为 entity_key`);
    if (col.pii && col.personal_identity) fail(`的列「${name}」不得同时声明为实名列与个人身份键`);
    if (name === p.entity_key && col.personal_identity?.class === "reference_key")
      fail(`的主体键「${name}」不得声明为 reference_key`);
  }
  if (p.role === "entity_survival") {
    if (p.k_anonymity > 0) fail("是全局存续流，不得声明 k_anonymity");
    if (p.sensitivity.length) fail("是全局存续流，不得声明敏感域");
    for (const [name, col] of Object.entries(p.columns)) {
      if (name === p.entity_key || name === p.time_column) continue;
      if (col.pii || col.sensitivity.length)
        fail(`是全局存续流，列「${name}」不得声明实名或敏感域`);
    }
  }
  if (p.role === "org_aggregate") {
    if (p.k_anonymity > 0) fail("是组织级事实，不得声明 k_anonymity");
    for (const [name, col] of Object.entries(p.columns))
      if (col.personal_identity) fail(`是组织级事实，列「${name}」不得声明个人身份键`);
  }
  if (p.privacy_tier === "strict_anonymous") {
    if (p.k_anonymity < 2) fail("为强匿名源，k_anonymity 必须为不小于 2 的整数");
    if (!p.anonymous_key) fail("为强匿名源，必须声明 anonymous_key");
    if (!p.strict_slice_keys.length) fail("为强匿名源，必须声明至少一个 strict_slice_keys");
    const slices = new Set(p.strict_slice_keys);
    for (const c of p.strict_slice_keys) {
      const col = own(p.columns, c);
      if (col && (col.pii || col.personal_identity || c === p.anonymous_key))
        fail(`的安全切片「${c}」不得是身份键或实名列`);
    }
    for (const c of p.strict_answer_keys) {
      const col = own(p.columns, c);
      if (
        col &&
        (col.pii ||
          col.personal_identity ||
          c === p.anonymous_key ||
          slices.has(c) ||
          c === p.time_column)
      )
        fail(`的作答列「${c}」不得与身份键、实名列、时间列或安全切片重叠`);
    }
    for (const [name, col] of Object.entries(p.columns))
      if (col.pii || col.personal_identity)
        fail(`是强匿名源，列「${name}」不得声明实名或个人身份键`);
  } else {
    if (p.anonymous_key) fail("不是强匿名源，不得声明 anonymous_key");
    if (p.strict_slice_keys.length || p.strict_answer_keys.length)
      fail("不是强匿名源，不得声明 strict_slice_keys 或 strict_answer_keys");
  }
  return out;
}

/** Validates a standalone `policy.yml` / `policy.json` document including role and ref invariants. */
export function parsePolicy(input: unknown): GovernancePolicy {
  const expanded = expandColumnSets(input, "治理策略", ColumnPolicySchema);
  const parsed = GovernancePolicySchema.safeParse(expanded);
  if (!parsed.success) {
    const issue = (i: z.core.$ZodIssue) =>
      diagnostic(
        "CATALOG_INVALID",
        "",
        `治理策略「${i.path.join(".")}」：${i.message}`,
        "修正策略",
      );
    throw new KernelError(parsed.error.issues.map(issue));
  }
  const issues = Object.entries(parsed.data.sources).flatMap(([id, p]) =>
    sourcePolicyIssues(id, p),
  );
  if (issues.length) throw new KernelError(issues);
  return parsed.data;
}
