import { z } from "zod";
import {
  ColumnSpecSchema,
  ExprSchema,
  exprColumns,
  IDENT_RE,
  type ColumnSpec,
  type Expr,
} from "./ir.ts";
import {
  diagnostic,
  KernelError,
  type KernelDiagnostic,
  type PrivacyTier,
  type SourceRole,
  type TimeGrain,
} from "./types.ts";

export interface OrgScopeSpec {
  org_column: string;
  dept_id_column?: string;
  dept_path_column?: string;
  context_label: string;
}

export interface SourceSpec {
  id: string;
  title: string;
  role: SourceRole;
  table_ref: string;
  privacy_tier: PrivacyTier;
  /** Entity whose `entity_key` column identifies a row (person, process, ...). */
  entity?: string;
  time_column: string;
  time_grain: TimeGrain;
  org_scope?: OrgScopeSpec;
  default_predicate?: Expr;
  safe_slice_dimensions?: string[];
  k_anonymity?: number;
  sensitivity?: string[];
  columns: Record<string, ColumnSpec>;
}

export interface Catalog {
  sources: Record<string, SourceSpec>;
}

export interface PublicationManifest {
  vintage: string;
  published_at: string;
  watermarks: Record<string, string>;
}

const ident = z.string().regex(IDENT_RE);
const TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

const SourceSpecSchema: z.ZodType<SourceSpec> = z.strictObject({
  id: ident,
  title: z.string().min(1),
  role: z.enum([
    "entity_state",
    "entity_event",
    "entity_survival",
    "org_aggregate",
    "anonymous_survey",
    "process_event",
  ]),
  table_ref: z
    .string()
    .min(1)
    .refine((s) => TABLE_RE.test(s) || s.endsWith(".parquet"), "须为表名或 Parquet 路径"),
  privacy_tier: z.enum(["governed_business", "strict_anonymous"]),
  entity: ident.optional(),
  time_column: ident,
  time_grain: z.enum(["day", "month", "wave", "year"]),
  org_scope: z
    .strictObject({
      org_column: ident,
      dept_id_column: ident.optional(),
      dept_path_column: ident.optional(),
      context_label: z.string().min(1),
    })
    .optional(),
  default_predicate: ExprSchema.optional(),
  safe_slice_dimensions: z.array(ident).optional(),
  k_anonymity: z.number().int().min(0).optional(),
  sensitivity: z.array(z.string().min(1)).optional(),
  columns: z.record(ident, ColumnSpecSchema),
});

const CatalogSchema = z.strictObject({ sources: z.record(ident, SourceSpecSchema) });

export const PublicationManifestSchema: z.ZodType<PublicationManifest> = z.strictObject({
  vintage: z.string().min(1),
  published_at: z.string().min(1),
  watermarks: z.record(
    z.string(),
    z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/),
  ),
});

export function isPersonIdentity(identity: ColumnSpec["identity"]): boolean {
  return !!identity && (identity.entity === "employee" || identity.person_entity === true);
}

export function orgColumns(scope: OrgScopeSpec | undefined): string[] {
  if (!scope) return [];
  return [scope.org_column, scope.dept_id_column, scope.dept_path_column].filter(
    (c): c is string => !!c,
  );
}

/** Row-identifying `entity_key` column of an entity source. */
export function entityKey(source: SourceSpec): string | undefined {
  return Object.entries(source.columns).find(
    ([, c]) => c.identity?.class === "entity_key" && c.identity.entity === source.entity,
  )?.[0];
}

/** Response key of a strict-anonymous survey; its distinct count is the k-anonymity support. */
export function anonymousKey(source: SourceSpec): string | undefined {
  return Object.entries(source.columns).find(([, c]) => c.identity?.class === "anonymous_key")?.[0];
}

const ROLES_WITH_ENTITY = new Set<SourceRole>([
  "entity_state",
  "entity_event",
  "entity_survival",
  "process_event",
]);

function validateSource(
  key: string,
  s: SourceSpec,
  otherOrgColumns: Set<string>,
): KernelDiagnostic[] {
  const out: KernelDiagnostic[] = [];
  const fail = (message: string, suggestion: string) =>
    out.push(diagnostic("CATALOG_INVALID", "", `数据源「${s.id}」${message}`, suggestion));
  const has = (c: string) => Object.hasOwn(s.columns, c);
  if (key !== s.id) fail(`的注册键「${key}」与 id 不一致`, "保持 sources 键名与 id 相同");
  const time = s.columns[s.time_column];
  if (!time || (time.scalar !== "date" && time.scalar !== "timestamp"))
    fail(`的时间列「${s.time_column}」不存在或不是日期类型`, "声明 date/timestamp 类型的时间列");
  for (const c of orgColumns(s.org_scope))
    if (!has(c)) fail(`的组织列「${c}」未在 columns 中声明`, "补充组织范围列的列定义");
  if (s.default_predicate)
    for (const c of exprColumns(s.default_predicate))
      if (!has(c)) fail(`的默认纳入规则引用了未知列「${c}」`, "默认纳入规则只能引用本源列");
  const columns = Object.values(s.columns);
  if (columns.some((c) => c.pii && c.identity))
    fail("实名列不得同时声明为实体键或匿名键", "为实名展示列与主键分别建列");
  const personKeys = columns.filter(
    (c) => c.identity?.class === "entity_key" && isPersonIdentity(c.identity),
  );
  if (ROLES_WITH_ENTITY.has(s.role)) {
    if (!s.entity) fail(`（${s.role}）缺少 entity 声明`, "声明该源的实体类型");
    else if (
      !columns.some((c) => c.identity?.class === "entity_key" && c.identity.entity === s.entity)
    )
      fail(`缺少实体「${s.entity}」的 entity_key 列`, "为主键列声明 identity");
  }
  if (s.role !== "entity_survival" && !s.org_scope)
    fail(`（${s.role}）缺少 org_scope`, "声明组织范围列以接受查看者行级权限");
  if (s.role === "entity_survival") {
    if (s.org_scope) fail("是全局存续流，不得声明 org_scope", "移除 org_scope");
    if (s.sensitivity?.length || columns.some((c) => c.pii || c.sensitivity?.length))
      fail("是全局存续流，不得包含敏感或实名列", "仅保留实体键、时间与在职状态列");
    for (const c of Object.keys(s.columns))
      if (otherOrgColumns.has(c))
        fail(`是全局存续流，不得暴露其他组织属性列「${c}」`, "移除组织归属类列");
  }
  if (s.role === "org_aggregate" && personKeys.length)
    fail("是组织级事实，不得包含个人实体键", "移除个人主键列");
  if (s.role === "anonymous_survey") {
    if (!columns.some((c) => c.identity?.class === "anonymous_key"))
      fail("缺少 anonymous_key 列", "为答卷编号声明 anonymous_key");
    if (personKeys.length || columns.some((c) => c.pii))
      fail("是匿名问卷，不得包含个人主键或实名列", "移除个人标识列");
  }
  if ((s.privacy_tier === "strict_anonymous") !== (s.role === "anonymous_survey"))
    fail("的隐私级别 strict_anonymous 只能且必须用于匿名问卷", "调整 role 或 privacy_tier");
  if (
    s.privacy_tier !== "strict_anonymous" &&
    columns.some((c) => c.identity?.class === "anonymous_key")
  )
    fail("不是强匿名源，不得声明 anonymous_key 列", "匿名键只属于匿名问卷");
  if (s.k_anonymity && (s.role === "entity_survival" || s.role === "org_aggregate"))
    fail(`（${s.role}）不得声明 k_anonymity`, "k 匿名只约束逐个体数据源与匿名问卷");
  if (s.privacy_tier === "strict_anonymous") {
    if (!s.safe_slice_dimensions?.length)
      fail("为强匿名源，必须声明 safe_slice_dimensions", "列出允许切片的维度");
    for (const c of s.safe_slice_dimensions ?? [])
      if (!has(c)) fail(`的安全切片维度「${c}」未声明`, "补充列定义");
  }
  return out;
}

/** Validates a catalog; role semantics are enforced here so the type checker can trust them. */
export function defineCatalog(input: unknown): Catalog {
  const parsed = CatalogSchema.safeParse(input);
  if (!parsed.success)
    throw new KernelError(
      parsed.error.issues.map((issue) =>
        diagnostic(
          "CATALOG_INVALID",
          "",
          `目录字段「${issue.path.join(".")}」不合法：${issue.message}`,
          "按 SourceSpec 规范修正目录",
        ),
      ),
    );
  const catalog = parsed.data;
  const sources = Object.entries(catalog.sources);
  const diagnostics = sources.flatMap(([key, s]) => {
    const others = new Set(
      sources.filter(([k]) => k !== key).flatMap(([, o]) => orgColumns(o.org_scope)),
    );
    return validateSource(key, s, others);
  });
  if (diagnostics.length) throw new KernelError(diagnostics);
  return catalog;
}

export function parseManifest(input: unknown): PublicationManifest {
  const parsed = PublicationManifestSchema.safeParse(input);
  if (!parsed.success)
    throw new KernelError([
      diagnostic(
        "CATALOG_INVALID",
        "",
        "发布清单不合法",
        "提供 vintage、published_at 与 watermarks",
      ),
    ]);
  return parsed.data;
}
