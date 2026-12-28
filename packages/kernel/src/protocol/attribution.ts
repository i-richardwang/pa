import { z } from "zod";
import { comparisonPair, type CrystalBoxPayload, CrystalBoxPayloadSchema } from "./card.ts";
import {
  QuantityKindSchema,
  ValueUnitSchema,
  ScalarSchema,
  TrustBadgeSchema,
} from "./schema_primitives.ts";
import type { OutputColumn } from "./types.ts";
import type { ViewSpec } from "./view_spec.ts";

export const ATTRIBUTION_ID_PREFIX = "attr_";
export const isAttributionId = (id: string): boolean => id.startsWith(ATTRIBUTION_ID_PREFIX);
const TITLE_SUFFIX = " · 归因拆解";
export const attributionTitle = (cardTitle: string): string => cardTitle + TITLE_SUFFIX;
export const explainedTitle = ({ title }: Pick<AttributionPayload, "title">): string =>
  title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length) : title;

export const DEFAULT_ATTRIBUTION_SLICES = 10;
export const MAX_ATTRIBUTION_SLICES = 200;
export const MAX_ATTRIBUTION_DIMENSIONS = 24;
export const ATTRIBUTION_SCOPE_CHANGED = "当前账号的组织权限已变化，请先重新查询主卡后再继续探索。";
export const PROTECTED_REASON = "分组受隐私保护，无法确认所有分组都可披露。";
export const ORTHOGONAL_DIMENSIONS_NOTE =
  "各维度独立拆解同一整体，维度之间不能相加，也不能据此判断因果关系。";

const name = { key: z.string().min(1), title: z.string() };
const dimensionName = z.strictObject(name);
export type DimensionName = z.infer<typeof dimensionName>;
const measure = z.strictObject({
  ...name,
  default_dimension: z.string().trim().min(1),
  quantity: QuantityKindSchema.optional(),
  value_unit: ValueUnitSchema.optional(),
});
const number = z.number();
const part = {
  key: ScalarSchema,
  contribution: number,
  share: number
    .nonnegative()
    .max(1 + 1e-6)
    .nullable(),
};
const change = {
  ...part,
  current: number.nullable(),
  reference: number.nullable(),
  status: z.enum(["active", "new", "vanished"]),
};
const totals = {
  positive_total: number.nonnegative(),
  negative_total: number.nonpositive(),
};
export const isSameSign = (d: { positive_total: number; negative_total: number }) =>
  d.positive_total === 0 || d.negative_total === 0;
const explained = {
  ...name,
  status: z.literal("explained"),
};
const breakdown = z.discriminatedUnion("kind", [
  z.strictObject({
    ...explained,
    kind: z.literal("additive_structure"),
    ...totals,
    slices: z.array(z.strictObject(part)),
  }),
  z.strictObject({
    ...explained,
    kind: z.literal("weighted_deviation"),
    denominator_title: z.string(),
    slices: z.array(
      z.strictObject({
        key: ScalarSchema,
        current: number.nullable(),
        weight: number.nonnegative(),
        gap: number.nullable(),
        deviation: number,
      }),
    ),
  }),
  z.strictObject({
    ...explained,
    kind: z.literal("additive_change"),
    ...totals,
    slices: z.array(z.strictObject(change)),
  }),
  z.strictObject({
    ...explained,
    kind: z.literal("weighted_change"),
    ...totals,
    denominator_title: z.string(),
    midpoint: number,
    rate_effect_total: number,
    mix_effect_total: number,
    slices: z.array(
      z.strictObject({
        ...change,
        rate_effect: number,
        mix_effect: number,
        weight: number.nonnegative(),
        reference_weight: number.nonnegative(),
      }),
    ),
  }),
]);
const dimension = z.union([
  breakdown,
  z.strictObject({
    ...name,
    status: z.enum(["unconserved", "protected", "skipped"]),
    reason: z.string(),
  }),
]);
export type ExplainedDimension = z.infer<typeof breakdown>;
export type AttributionSlice = ExplainedDimension["slices"][number];
export type AttributionDimension = z.infer<typeof dimension>;

export const DIFFERENCE = {
  time: "变化",
  group: "差异",
  caliber: "口径差异",
  run: "差异",
} as const;

export function attributionCalculation(weighted: boolean, compared: boolean) {
  if (!compared)
    return weighted
      ? "加权偏离是本组与整体的差距乘以体量占比。各组正负相抵为 0，不代表移除该组后的直接变化。"
      : "各组数值相加等于整体。";
  return weighted
    ? "整体贡献 = 自身贡献 + 构成贡献。各组贡献相加等于当前与对照的整体差值。"
    : "各组贡献为当前值减对照值，相加等于整体差值。";
}
const findings = {
  base_run_id: z.string().min(1),
  scope_note: z.string().optional(),
  publication_version: z.string(),
  measure,
  measures: z.array(measure).min(1),
  current_total: number,
  dimensions: z.array(dimension),
  available_dimensions: z.array(dimensionName.extend({ also_for: z.array(z.string()).optional() })),
  scanned: z.literal(true).optional(),
};
const structure = z.strictObject({
  ...findings,
  mode: z.literal("structure"),
  comparison_kind: z.never().optional(),
  comparison_label: z.never().optional(),
  reference_total: z.never().optional(),
  delta: z.never().optional(),
});
const comparison = z.strictObject({
  ...findings,
  mode: z.literal("change"),
  comparison_kind: z.enum(["time", "group", "caliber", "run"]),
  comparison_label: z.string().optional(),
  reference_total: number,
  delta: number,
});
const stored = z.discriminatedUnion("mode", [structure, comparison]);
function validateFindings(
  { mode, dimensions, available_dimensions, measure, measures }: z.infer<typeof stored>,
  ctx: z.RefinementCtx,
) {
  const available = new Set(available_dimensions.map((d) => d.key));
  const selected = measures.find((m) => m.key === measure.key);
  if (
    selected?.default_dimension !== measure.default_dimension ||
    !available.has(measure.default_dimension)
  )
    ctx.addIssue({ code: "custom", path: ["measure"], message: "当前指标或默认维度不可用" });
  const seen = new Set<string>();
  if (available.size !== available_dimensions.length)
    ctx.addIssue({ code: "custom", path: ["available_dimensions"], message: "重复的可用维度" });
  let kind: ExplainedDimension["kind"] | undefined;
  for (const [i, d] of dimensions.entries()) {
    if (!available.has(d.key) || seen.has(d.key))
      ctx.addIssue({ code: "custom", path: ["dimensions", i, "key"], message: "未知或重复的维度" });
    seen.add(d.key);
    if (d.status !== "explained") continue;
    if (new Set(d.slices.map((s) => s.key)).size !== d.slices.length)
      ctx.addIssue({ code: "custom", path: ["dimensions", i, "slices"], message: "重复的分组" });
    if (d.kind !== "weighted_deviation" && !isSameSign(d) && d.slices.some((s) => s.share !== null))
      ctx.addIssue({
        code: "custom",
        path: ["dimensions", i, "slices"],
        message: "正负贡献相抵时不能展示占比",
      });
    kind ??= d.kind;
    if (d.kind !== kind || d.kind.endsWith("_change") !== (mode === "change"))
      ctx.addIssue({
        code: "custom",
        path: ["dimensions", i, "kind"],
        message: "维度计算方式与归因不一致",
      });
  }
}
export const AttributionFindingsSchema = stored.superRefine(validateFindings);
export type AttributionFindings = z.infer<typeof AttributionFindingsSchema>;
const display = {
  run_id: z.string().startsWith(ATTRIBUTION_ID_PREFIX),
  title: z.string(),
  trust_badge: TrustBadgeSchema,
  scope: z.array(z.string()).optional(),
  calculation: z.string().min(1),
  scope_changed: z.literal(true).optional(),
  current_label: z.string(),
  redacted_dimensions: z.number().int().nonnegative().optional(),
};
export const AttributionPayloadSchema = z
  .discriminatedUnion("mode", [
    structure.extend({ ...display, reference_label: z.never().optional() }),
    comparison.extend({ ...display, reference_label: z.string().trim().min(1) }),
  ])
  .superRefine(validateFindings);
export type AttributionPayload = z.infer<typeof AttributionPayloadSchema>;
export type CardPayload = CrystalBoxPayload | AttributionPayload;
export const CardPayloadSchema: z.ZodType<CardPayload> = z.union([
  CrystalBoxPayloadSchema,
  AttributionPayloadSchema,
]);
export const isAttribution = (payload: CardPayload): payload is AttributionPayload =>
  isAttributionId(payload.run_id);

export function canExploreAttribution(
  p: Pick<AttributionPayload, "scope_changed">,
  d: AttributionDimension,
): boolean {
  return !p.scope_changed && (d.status === "explained" || d.status === "unconserved");
}

export const pinnedDimensions = ({ filters = [] }: Pick<ViewSpec, "filters">): Set<string> =>
  new Set(
    filters
      .filter(
        (f) => f.op === "eq" || f.op === "is_null" || (f.op === "in" && f.values.length === 1),
      )
      .map((f) => f.column),
  );

/** Ordinary counts remain available to explicit requests for a breakdown. */
export function explainableMeasures(
  payload: Pick<CrystalBoxPayload, "columns" | "comparison">,
): OutputColumn[] {
  return payload.columns.filter(
    (c) =>
      c.attribution &&
      (payload.comparison
        ? payload.comparison.comparable && comparisonPair(payload.comparison, c.key)
        : c.attribution.kind !== "additive"),
  );
}
