import {
  isValidIsoDate,
  ISO_DATE_RE,
  ISO_MONTH_RE,
  isRecord,
  TimeGrainSchema,
} from "../protocol/schema_primitives.ts";
import { z } from "zod";
import type { OrgScopeLevel, OrgScopeSource } from "../protocol/org.ts";
import {
  PHYSICAL_SCALAR,
  ColumnSpecSchema,
  ExprSchema,
  exprColumns,
  type ColumnSpec,
  type Expr,
} from "./ir.ts";
import { IDENT_RE, ColumnNameSchema } from "../protocol/schema_primitives.ts";
import {
  diagnostic,
  KernelError,
  own,
  PRIVACY_TIERS,
  SOURCE_ROLES,
  type KernelDiagnostic,
  type PrivacyTier,
  type SourceRole,
  type TimeGrain,
} from "../protocol/types.ts";

interface OrgScopeSpec {
  org_column: string;
  dept_id_column?: string;
  /**
   * `/id1/id2/` path from the root department down to the row's own. Department grants match its
   * segments, so each segment must be a department id as `dept_id_column` holds them.
   */
  dept_path_column?: string;
  dept_label_column?: string;
  /** Organization levels from the broadest down, ending at the department where one is listed. */
  hierarchy?: string[];
  /** Columns outside `hierarchy` whose values span several organizations, as a legal entity may. */
  coarser_columns?: string[];
  context_label: string;
}

export interface SourceSpec {
  id: string;
  title: string;
  description?: string;
  role: SourceRole;
  table_ref: string;
  /** Optional publication-relative table path recorded by the host loader for stable logic digests. */
  logical_table_ref?: string;
  privacy_tier: PrivacyTier;
  /** Entity whose single `entity_key` column identifies a row (person, process, ...). */
  entity?: string;
  time_column: string;
  time_grain: TimeGrain;
  org_scope?: OrgScopeSpec;
  default_predicate?: Expr;
  safe_slice_dimensions?: string[];
  k_anonymity?: number;
  /** Candidate unique keys verified non-null and duplicate-free in published data. */
  unique_keys?: string[][];
  columns: Record<string, ColumnSpec>;
}

export interface OrgDirectorySpec {
  table_ref: string;
  /** Optional publication-relative table path recorded by the host loader. */
  logical_table_ref?: string;
}

export interface DimensionHierarchySpec {
  title: string;
  levels: string[];
  level_tiers?: Record<string, string>;
}

export interface Catalog {
  verified_vintage?: string;
  org_directory?: OrgDirectorySpec;
  hierarchies?: Record<string, DimensionHierarchySpec>;
  sources: Record<string, SourceSpec>;
}

/** The `manifest.json` of a publication: its identity, watermarks and the digest of every file. */
export type PublicationManifest = z.infer<typeof PublicationManifestSchema>;
/** What an analysis reads of a publication; the files behind it are the host's to verify. */
export type Publication = Pick<
  PublicationManifest,
  "vintage" | "published_at" | "watermarks" | "coverage_starts"
>;
const ident = z.string().regex(IDENT_RE);
const TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

const tableRefSchema = z
  .string()
  .min(1)
  .refine((s) => TABLE_RE.test(s) || s.endsWith(".parquet"), "须为表名或 Parquet 路径");

const OrgDirectorySpecSchema: z.ZodType<OrgDirectorySpec> = z.strictObject({
  table_ref: tableRefSchema,
  logical_table_ref: z.string().min(1).optional(),
});

const DimensionHierarchySpecSchema: z.ZodType<DimensionHierarchySpec> = z.strictObject({
  title: z.string().min(1),
  levels: z
    .array(ident)
    .min(2, "层级至少需要 2 个列")
    .refine((xs) => new Set(xs).size === xs.length, "层级列不能重复"),
  level_tiers: z.record(ident, z.string().min(1)).optional(),
});

const SourceSpecSchema: z.ZodType<SourceSpec> = z.strictObject({
  id: ident,
  title: z.string().min(1),
  description: z.string().trim().min(1).optional(),
  role: z.enum(SOURCE_ROLES),
  table_ref: tableRefSchema,
  logical_table_ref: z.string().min(1).optional(),
  privacy_tier: z.enum(PRIVACY_TIERS),
  entity: ident.optional(),
  time_column: ident,
  time_grain: TimeGrainSchema,
  org_scope: z
    .strictObject({
      org_column: ident,
      dept_id_column: ident.optional(),
      dept_path_column: ident.optional(),
      dept_label_column: ident.optional(),
      hierarchy: z
        .array(ident)
        .refine((xs) => new Set(xs).size === xs.length, "组织层级不能重复")
        .optional(),
      coarser_columns: z.array(ident).optional(),
      context_label: z.string().min(1),
    })
    .optional(),
  default_predicate: ExprSchema.optional(),
  safe_slice_dimensions: z.array(ident).optional(),
  k_anonymity: z.number().int().min(0).optional(),
  unique_keys: z
    .array(
      z
        .array(ident)
        .min(1, "唯一键至少需要 1 列")
        .refine((xs) => new Set(xs).size === xs.length, "唯一键内不能重复列名"),
    )
    .min(1, "unique_keys 至少需要声明 1 组唯一键")
    .optional(),
  columns: z.record(ColumnNameSchema, ColumnSpecSchema),
});

const CatalogSchema = z.strictObject({
  org_directory: OrgDirectorySpecSchema.optional(),
  hierarchies: z.record(ident, DimensionHierarchySpecSchema).optional(),
  sources: z.record(ident, SourceSpecSchema),
});

export const WatermarkSchema = z
  .string()
  .refine(
    (v) => ISO_MONTH_RE.test(v) || (ISO_DATE_RE.test(v) && isValidIsoDate(v)),
    "水位线不是有效的日历日期",
  );
const PublishedFileSchema = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/i, "须为 64 位十六进制 SHA-256"),
  rows: z.number().int().nonnegative().optional(),
  available_through: WatermarkSchema.optional(),
});
const PublicationManifestSchema = z.strictObject({
  schema_version: z.literal(3),
  vintage: z.string().min(1),
  published_at: z.string().min(1),
  watermarks: z.record(z.string(), WatermarkSchema),
  coverage_starts: z.record(z.string(), WatermarkSchema).optional(),
  files: z.record(z.string().min(1), PublishedFileSchema),
});
/** The digest table every supported manifest version carries. */
const DigestTableSchema = z.object({
  schema_version: z.union([z.literal(2), z.literal(3)], "须为 2 或 3"),
  files: z.record(z.string().min(1), PublishedFileSchema.strip()),
});

/**
 * Whether an identity names a natural person, as its `person_entity` declares. A catalog that
 * omits the declaration reads `employee` — and no other entity — as a person, which is what
 * externally published semantic packages without the field rely on.
 */
export function isPersonIdentity(identity: ColumnSpec["identity"]): boolean {
  return !!identity && (identity.person_entity ?? identity.entity === "employee");
}

export function orgScopeLevel(source: SourceSpec): OrgScopeLevel | undefined {
  if (!source.org_scope) return undefined;
  return source.org_scope.dept_path_column ? "department" : "organization";
}

export function orgScopeSources(sources: Iterable<SourceSpec>): OrgScopeSource[] {
  const scopes = new Map<string, OrgScopeSource>();
  for (const source of sources) {
    const level = orgScopeLevel(source);
    if (level) scopes.set(source.id, { id: source.id, title: source.title, level });
  }
  return [...scopes.values()];
}

export function orgColumns(scope: OrgScopeSpec | undefined): string[] {
  if (!scope) return [];
  return [scope.org_column, scope.dept_id_column, scope.dept_path_column].filter(
    (c): c is string => !!c,
  );
}

/** Every column an organization scope names; each must exist on the source. */
export function scopeColumns(scope: OrgScopeSpec | undefined): string[] {
  const label = scope?.dept_label_column ? [scope.dept_label_column] : [];
  const levels = [...(scope?.hierarchy ?? []), ...(scope?.coarser_columns ?? [])];
  return [...new Set([...orgColumns(scope), ...label, ...levels])];
}

/** Subject key of an entity source: the single `entity_key` column of `source.entity`. */
export function entityKey(source: SourceSpec): string | undefined {
  return Object.entries(source.columns).find(([, c]) => c.identity?.class === "entity_key")?.[0];
}

/**
 * Structural per-period grain implied by a source's role (calendar-bucketed grains only; `wave`
 * binds date ranges rather than a single truncated point). For `org_aggregate`, explicit
 * `unique_keys` override the default org-only grain so multi-dimensional aggregate tables (e.g.,
 * cost categories or employee classes, including nullable group-control org rows) declare their
 * true physical grain instead of falsely assuming one row per `(org_columns, time@grain)`.
 */
export function implicitSourceGrain(source: SourceSpec): string[] | undefined {
  if (source.time_grain === "wave") return undefined;
  if (source.role === "entity_state" || source.role === "entity_survival") {
    const key = entityKey(source);
    return key ? [key] : undefined;
  }
  if (source.role === "org_aggregate") {
    if (source.unique_keys?.length) return undefined;
    const cols = orgColumns(source.org_scope);
    return cols.length ? cols : undefined;
  }
  return undefined;
}

/**
 * Calendar-bucketed per-period grains declared via `unique_keys` on a non-wave `org_aggregate`
 * source (every declared key containing `time_column`, with `time_column` stripped). Verified at
 * `time_grain` bucket granularity by publication verification.
 */
export function explicitPerPeriodGrains(source: SourceSpec): string[][] {
  if (
    source.role !== "org_aggregate" ||
    source.time_grain === "wave" ||
    !source.unique_keys?.length
  )
    return [];
  return source.unique_keys
    .filter((k) => k.includes(source.time_column))
    .map((k) => k.filter((c) => c !== source.time_column));
}

/** Response key of a strict-anonymous survey; its distinct count is the k-anonymity support. */
export function anonymousKey(source: SourceSpec): string | undefined {
  return Object.entries(source.columns).find(([, c]) => c.identity?.class === "anonymous_key")?.[0];
}

/** Implicit structural columns required to execute reads of `source`, deduplicated and sorted. */
export function structuralColumns(source: SourceSpec): string[] {
  const cols = [
    source.time_column,
    entityKey(source),
    anonymousKey(source),
    ...orgColumns(source.org_scope),
    ...(source.default_predicate ? exprColumns(source.default_predicate) : []),
  ].filter((c): c is string => c !== undefined);
  return [...new Set(cols)].sort();
}

export const ROLES_WITH_ENTITY = new Set<SourceRole>([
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
  const time = has(s.time_column) ? s.columns[s.time_column] : undefined;
  if (!time || (time.scalar !== "date" && time.scalar !== "timestamp"))
    fail(`的时间列「${s.time_column}」不存在或不是日期类型`, "声明 date/timestamp 类型的时间列");
  for (const c of scopeColumns(s.org_scope))
    if (!has(c)) fail(`的组织列「${c}」未在 columns 中声明`, "补充组织范围列的列定义");
  if (s.default_predicate)
    for (const c of exprColumns(s.default_predicate))
      if (!has(c)) fail(`的默认纳入规则引用了未知列「${c}」`, "默认纳入规则只能引用本源列");
  for (const [name, c] of Object.entries(s.columns))
    if (c.physical_type && PHYSICAL_SCALAR[c.physical_type] !== c.scalar)
      fail(
        `的列「${name}」物理类型 ${c.physical_type} 与 ${c.scalar} 不一致`,
        "physical_type 须与 scalar 同族",
      );
  const columns = Object.values(s.columns);
  if (columns.some((c) => c.pii && c.identity))
    fail("实名列不得同时声明为实体键或匿名键", "为实名展示列与主键分别建列");
  const personKeys = columns.filter(
    (c) => c.identity?.class !== "anonymous_key" && isPersonIdentity(c.identity),
  );
  const subjectKeys = columns.filter((c) => c.identity?.class === "entity_key");
  if (ROLES_WITH_ENTITY.has(s.role) && !s.entity)
    fail(`（${s.role}）缺少 entity 声明`, "声明该源的实体类型");
  else if (ROLES_WITH_ENTITY.has(s.role) && subjectKeys.length !== 1)
    fail(
      `须且只能声明一个实体「${s.entity}」的 entity_key 列（当前 ${subjectKeys.length} 个）`,
      "主体键声明为 entity_key，外键（如直属上级）声明为 reference_key",
    );
  if (subjectKeys.some((c) => c.identity!.entity !== s.entity))
    fail("的 entity_key 只能标识本源主体实体", "引用其他实体的键请声明为 reference_key");
  if (s.role !== "entity_survival" && !s.org_scope)
    fail(`（${s.role}）缺少 org_scope`, "声明组织范围列以接受查看者行级权限");
  if (s.role === "entity_survival") {
    if (s.org_scope) fail("是全局存续流，不得声明 org_scope", "移除 org_scope");
    for (const [name, c] of Object.entries(s.columns)) {
      if (c.identity?.class === "entity_key" || name === s.time_column) continue;
      const plain = c.scalar === "string" || c.scalar === "boolean";
      if (!plain || c.identity || c.pii || c.quantity)
        fail(
          `是全局存续流，列「${name}」只能是普通文本或布尔状态列`,
          "仅保留实体键、时间与在职状态列",
        );
      if (otherOrgColumns.has(name))
        fail(`是全局存续流，不得暴露其他组织属性列「${name}」`, "移除组织归属类列");
    }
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
  if (s.unique_keys) {
    if (s.role === "entity_survival" || s.role === "anonymous_survey")
      fail(
        `（${s.role}）不得声明 unique_keys`,
        "unique_keys 仅用于实体快照、事件、流程事件或组织汇总数据源",
      );
    for (const uk of s.unique_keys)
      for (const c of uk) {
        if (!has(c)) fail(`的 unique_keys 引用了未声明列「${c}」`, "在 columns 中补充该列定义");
        else if (s.columns[c]!.pii)
          fail(`的 unique_keys 不得包含实名列「${c}」`, "从 unique_keys 中移除实名列");
      }
  }
  if (s.privacy_tier === "strict_anonymous") {
    if ((s.k_anonymity ?? 0) < 2)
      fail("为强匿名源，必须声明不小于 2 的整数 k_anonymity", "设置 k_anonymity，例如 5");
    if (!s.safe_slice_dimensions?.length)
      fail("为强匿名源，必须声明 safe_slice_dimensions", "列出允许切片的维度");
    for (const c of s.safe_slice_dimensions ?? []) {
      if (!has(c)) fail(`的安全切片维度「${c}」未声明`, "补充列定义");
      else if (s.columns[c]!.identity || s.columns[c]!.pii)
        fail(
          `的安全切片维度「${c}」不得是身份键或实名列`,
          "从 safe_slice_dimensions 中移除身份键与实名列",
        );
    }
  }
  return out;
}

/**
 * Expands top-level `column_sets` and per-source `use` arrays before strict schema parsing so
 * shared column groups have one source of truth while the resolved document stays identical.
 */
export function expandColumnSets(input: unknown, label: string, entrySchema: z.ZodType): unknown {
  if (!isRecord(input)) return input;
  const rawSets = input.column_sets;
  const rawSources = input.sources;
  const hasUse =
    isRecord(rawSources) &&
    Object.values(rawSources).some((s) => isRecord(s) && s.use !== undefined);
  if (rawSets === undefined && !hasUse) return input;

  const diagnostics: KernelDiagnostic[] = [];
  const fail = (message: string, suggestion: string) =>
    diagnostics.push(diagnostic("CATALOG_INVALID", "", message, suggestion));

  const sets: Record<string, Record<string, unknown>> = Object.create(null);
  if (rawSets !== undefined) {
    if (!isRecord(rawSets)) {
      fail(`${label}的 column_sets 必须是对象`, "按 column_sets: { set_name: { col: ... } } 声明");
    } else {
      for (const [setName, rawCols] of Object.entries(rawSets)) {
        if (!IDENT_RE.test(setName)) {
          fail(`${label}的 column_sets 键名「${setName}」不合法`, "使用小写 ASCII snake_case");
          continue;
        }
        if (!isRecord(rawCols)) {
          fail(`${label}的 column_sets「${setName}」必须是列定义对象`, "在集合下按列名声明列定义");
          continue;
        }
        const cleanCols: Record<string, unknown> = Object.create(null);
        for (const [colName, colDef] of Object.entries(rawCols)) {
          if (!ColumnNameSchema.safeParse(colName).success) {
            fail(
              `${label}的 column_sets「${setName}」包含非法列名「${colName}」`,
              "使用小写 ASCII snake_case",
            );
            continue;
          }
          const parsed = entrySchema.safeParse(colDef);
          if (!parsed.success)
            for (const issue of parsed.error.issues)
              fail(
                `${label}字段「column_sets.${setName}.${colName}${issue.path.length ? `.${issue.path.join(".")}` : ""}」不合法：${issue.message}`,
                "修正 column_sets 中的列定义",
              );
          cleanCols[colName] = colDef;
        }
        sets[setName] = cleanCols;
      }
    }
  }

  let expandedSources = rawSources;
  if (isRecord(rawSources)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const [srcKey, rawSrc] of Object.entries(rawSources)) {
      if (!IDENT_RE.test(srcKey)) {
        fail(`${label}的数据源键名「${srcKey}」不合法`, "使用小写 ASCII snake_case");
        continue;
      }
      if (!isRecord(rawSrc) || rawSrc.use === undefined) {
        out[srcKey] = rawSrc;
        continue;
      }
      const { use, columns, ...rest } = rawSrc;
      if (!Array.isArray(use) || !use.every((u) => typeof u === "string")) {
        fail(`${label}的数据源「${srcKey}」的 use 必须是集合名数组`, "写作 use: [shared_cols]");
        out[srcKey] = rawSrc;
        continue;
      }
      const merged: Record<string, unknown> = Object.create(null);
      for (const setName of use) {
        const set = own(sets, setName);
        if (!set) {
          const avail = Object.keys(sets).join("、") || "（无）";
          fail(
            `${label}的数据源「${srcKey}」引用了未声明的 column_sets「${setName}」`,
            `可用 column_sets：${avail}`,
          );
          continue;
        }
        for (const [colName, colDef] of Object.entries(set)) merged[colName] = colDef;
      }
      if (columns !== undefined) {
        if (!isRecord(columns)) {
          fail(
            `${label}的数据源「${srcKey}」的 columns 必须是对象`,
            "在 columns 下声明列覆盖或附加列",
          );
        } else {
          for (const [colName, colDef] of Object.entries(columns)) {
            if (!ColumnNameSchema.safeParse(colName).success) {
              fail(
                `${label}的数据源「${srcKey}」包含非法列名「${colName}」`,
                "使用小写 ASCII snake_case",
              );
              continue;
            }
            merged[colName] = colDef;
          }
        }
      }
      out[srcKey] = { ...rest, columns: { ...merged } };
    }
    expandedSources = { ...out };
  }

  if (diagnostics.length) throw new KernelError(diagnostics);
  const { column_sets: _, ...restRoot } = input;
  return { ...restRoot, sources: expandedSources };
}

function validateHierarchies(catalog: Catalog): KernelDiagnostic[] {
  if (!catalog.hierarchies) return [];
  const allColumns = new Set(Object.values(catalog.sources).flatMap((s) => Object.keys(s.columns)));
  const out: KernelDiagnostic[] = [];
  for (const [id, spec] of Object.entries(catalog.hierarchies)) {
    const levelSet = new Set(spec.levels);
    for (const col of spec.levels) {
      if (!allColumns.has(col))
        out.push(
          diagnostic(
            "CATALOG_INVALID",
            "",
            `分析层级「${id}」引用了未知列「${col}」`,
            "层级中的每一列都必须在至少一个数据源的 columns 中声明",
          ),
        );
    }
    if (spec.level_tiers) {
      for (const [col, tier] of Object.entries(spec.level_tiers)) {
        if (!levelSet.has(col))
          out.push(
            diagnostic(
              "CATALOG_INVALID",
              "",
              `分析层级「${id}」的 level_tiers 包含不属于 levels 的列「${col}」`,
              "level_tiers 的键必须属于该层级的 levels",
            ),
          );
        if (!tier.trim())
          out.push(
            diagnostic(
              "CATALOG_INVALID",
              "",
              `分析层级「${id}」的 level_tiers.${col} 不能为空字符串`,
              "为层级映射提供非空 tier_key",
            ),
          );
      }
    }
  }
  return out;
}

/** Validates a catalog; role semantics are enforced here so the type checker can trust them. */
export function defineCatalog(input: unknown): Catalog {
  const expanded = expandColumnSets(input, "目录", ColumnSpecSchema);
  const parsed = CatalogSchema.safeParse(expanded);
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
  const diagnostics = [
    ...sources.flatMap(([key, s]) => {
      const others = new Set(
        sources.filter(([k]) => k !== key).flatMap(([, o]) => orgColumns(o.org_scope)),
      );
      return validateSource(key, s, others);
    }),
    ...validateHierarchies(catalog),
  ];
  if (diagnostics.length) throw new KernelError(diagnostics);
  return catalog;
}

function parsePublished<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  throw new KernelError([
    diagnostic(
      "CATALOG_INVALID",
      "",
      `发布清单不合法：${issue.path.join(".") || "(root)"} ${issue.message}`,
      "声明 schema_version、vintage、published_at 与 watermarks，并在 files 中为每个文件登记 sha256",
    ),
  ]);
}

export const parseManifest = (input: unknown): PublicationManifest =>
  parsePublished(PublicationManifestSchema, input);

/** Digests of the files a v2 or v3 manifest publishes; one without them cannot be verified. */
export const parseManifestFiles = (input: unknown): PublicationManifest["files"] =>
  parsePublished(DigestTableSchema, input).files;
