import { EntityIdSchema, GroupBySchema, PresentationInputSchema } from "@pa/kernel/protocol";
import { z } from "zod";
import { validateAccessPackSources } from "../platform/access.ts";
import { MAX_BOARD_TEXT, TileSizeSchema } from "../protocol/boards.ts";
import { AccessPackInputSchema } from "../protocol/accounts.ts";
import { TermInputSchema } from "../protocol/terms.ts";
import type { AdminCatalogSource } from "../protocol/workspace.ts";
import type { PackageIssue } from "./publication_verification.ts";

export const SeedItemSchema = z
  .strictObject({
    title: EntityIdSchema,
    unit_id: EntityIdSchema.optional(),
    group_by: GroupBySchema.optional(),
    view_id: EntityIdSchema.optional(),
    presentation: PresentationInputSchema.optional(),
    introduction: z.string().trim().min(1).max(MAX_BOARD_TEXT).optional(),
    size: TileSizeSchema.optional(),
    trailing_months: z.int().min(1).max(60).optional(),
  })
  .refine((v) => !!v.unit_id !== !!v.view_id, "每条视图项须且只能声明 unit_id 或 view_id 之一")
  .refine((v) => v.group_by === undefined || !!v.unit_id, "引用官方视图时分组由视图声明");

export const SeedBoardSpecSchema = z.strictObject({
  title: EntityIdSchema,
  description: z.string(),
  narrative: z.string().max(MAX_BOARD_TEXT),
  artifacts: z.array(SeedItemSchema),
});

export const SeedAccessPackSchema = z.strictObject({
  ...AccessPackInputSchema.shape,
  id: EntityIdSchema,
});

export const SeedSpecSchema = z.strictObject({
  access_packs: z.array(SeedAccessPackSchema).default([]),
  dashboard: SeedBoardSpecSchema,
  report: SeedBoardSpecSchema,
  terms: z.array(TermInputSchema),
});

export type SeedItem = z.output<typeof SeedItemSchema>;
export type SeedBoardSpec = z.output<typeof SeedBoardSpecSchema>;
export type SeedAccessPack = z.output<typeof SeedAccessPackSchema>;
export type SeedSpec = z.output<typeof SeedSpecSchema>;

export interface SeedValidationContext {
  catalogSources: readonly AdminCatalogSource[];
  knownMembers: ReadonlySet<string>;
  unitIds: ReadonlySet<string>;
  viewIds: ReadonlySet<string>;
  scope?: string;
}

export interface SeedValidationResult {
  /** Normalized seed specification; present only when `issues` is empty. */
  spec?: SeedSpec;
  issues: PackageIssue[];
}

/**
 * Validates a whole `seed.json` document against live control-plane metadata before any write
 * occurs, collecting every issue across preset access packs, terms, and board/report references.
 */
export function validateSeedDocument(
  raw: unknown,
  ctx: SeedValidationContext,
): SeedValidationResult {
  const scope = ctx.scope ?? "seed.json";
  const issues: PackageIssue[] = [];
  const parsed = SeedSpecSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({
        scope,
        code: "SEED_INVALID",
        message: `seed 字段「${issue.path.join(".") || "(root)"}」不合法：${issue.message}`,
        suggestion: "按 seed.json 结构修正 access_packs、terms、dashboard 与 report 声明",
      });
    }
    return { issues };
  }

  const seenPackIds = new Set<string>();
  const seenPackNames = new Set<string>();
  const normalizedPacks: SeedAccessPack[] = [];
  for (const [index, pack] of parsed.data.access_packs.entries()) {
    const packScope = `${scope} · access_packs[${index}]（${pack.id}）`;
    if (seenPackIds.has(pack.id)) {
      issues.push({
        scope: packScope,
        code: "SEED_INVALID",
        message: `预设数据权限包 id「${pack.id}」重复`,
        suggestion: "确保 access_packs 中每项的 id 唯一",
      });
    } else {
      seenPackIds.add(pack.id);
    }
    if (seenPackNames.has(pack.name)) {
      issues.push({
        scope: packScope,
        code: "SEED_INVALID",
        message: `预设数据权限包名称「${pack.name}」重复`,
        suggestion: "确保 access_packs 中每项的 name 唯一",
      });
    } else {
      seenPackNames.add(pack.name);
    }
    try {
      const sources = validateAccessPackSources(pack.sources, ctx.catalogSources);
      normalizedPacks.push({ ...pack, sources });
    } catch (error) {
      issues.push({
        scope: packScope,
        code: "SEED_INVALID",
        message: error instanceof Error ? error.message : String(error),
        suggestion: "核对 catalog.yml 与治理策略中的数据源、列与下钻配置",
      });
    }
  }

  const seenTermNames = new Set<string>();
  for (const [index, term] of parsed.data.terms.entries()) {
    const termScope = `${scope} · terms[${index}]（${term.name}）`;
    if (seenTermNames.has(term.name)) {
      issues.push({
        scope: termScope,
        code: "SEED_INVALID",
        message: `预设业务术语名称「${term.name}」重复`,
        suggestion: "确保 terms 中每项的 name 唯一",
      });
    } else {
      seenTermNames.add(term.name);
    }
    for (const member of term.members ?? []) {
      if (!ctx.knownMembers.has(member)) {
        issues.push({
          scope: termScope,
          code: "SEED_INVALID",
          message: `业务术语关联了未知或不可公开关联的成员「${member}」`,
          suggestion: "只能关联当前已发布的非实名数据源、字段或官方指标",
        });
      }
    }
  }

  for (const [boardKey, board] of [
    ["dashboard", parsed.data.dashboard],
    ["report", parsed.data.report],
  ] as const) {
    for (const [index, item] of board.artifacts.entries()) {
      const itemScope = `${scope} · ${boardKey}.artifacts[${index}]（${item.title}）`;
      if (item.unit_id !== undefined && !ctx.unitIds.has(item.unit_id)) {
        issues.push({
          scope: itemScope,
          code: "SEED_INVALID",
          message: `引用的认证指标「${item.unit_id}」不存在或未通过校验`,
          suggestion: "核对 units/ 中已通过校验的认证指标 id",
        });
      }
      if (item.view_id !== undefined && !ctx.viewIds.has(item.view_id)) {
        issues.push({
          scope: itemScope,
          code: "SEED_INVALID",
          message: `引用的官方视图「${item.view_id}」不存在或未通过校验`,
          suggestion: "核对 views/ 中已通过校验的官方视图 id",
        });
      }
    }
  }

  if (issues.length > 0) return { issues };
  return { spec: { ...parsed.data, access_packs: normalizedPacks }, issues: [] };
}
