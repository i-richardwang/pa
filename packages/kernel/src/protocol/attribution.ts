import { z } from "zod";
import {
  comparisonPair,
  groupingArgument,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
  type CrystalDimensionOption,
} from "./card.ts";
import {
  QuantityKindSchema,
  ValueUnitSchema,
  ScalarSchema,
  type TrustBadge,
  TrustBadgeSchema,
} from "./schema_primitives.ts";
import { own, type OutputColumn, type Scalar } from "./types.ts";
import type { ViewSpec } from "./view_spec.ts";

/** Prefix of an attribution handle, which shares no id space with cards. */
export const ATTRIBUTION_ID_PREFIX = "attr_";
export const isAttributionId = (id: string): boolean => id.startsWith(ATTRIBUTION_ID_PREFIX);

const TITLE_SUFFIX = " · 归因拆解";
export const attributionTitle = (cardTitle: string): string => cardTitle + TITLE_SUFFIX;
/** Title of the card an attribution explains. */
export const explainedTitle = ({ title }: Pick<AttributionPayload, "title">): string =>
  title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length) : title;

/**
 * Slices of a dimension put before a reader or a model at first, and the most a model may ask for.
 * The payload itself holds every slice.
 */
export const DEFAULT_ATTRIBUTION_SLICES = 10;
export const MAX_ATTRIBUTION_SLICES = 200;
/** Dimensions one attribution breaks its total down by. */
export const MAX_ATTRIBUTION_DIMENSIONS = 8;

/** `change` breaks down the difference of a comparison, `structure` the value of one card. */
export type AttributionMode = "change" | "structure";

/**
 * What the contributions of a dimension add up to, established on the numbers themselves:
 * - `additive`: slice values sum to the total;
 * - `ratio_bennet`: the total is a ratio whose numerator and denominator both sum, so a slice
 *   contributes through its own rate and through its weight;
 * - `non_partitioning`: neither, so slices only describe and nothing sums.
 */
export type AttributionConservation = "additive" | "ratio_bennet" | "non_partitioning";

export const CONSERVATION_LABEL: Record<AttributionConservation, string> = {
  additive: "严格加总守恒",
  ratio_bennet: "比率水平+结构守恒",
  non_partitioning: "描述性切片",
};

/** What the figures of a slice are called wherever they are named. */
export const SLICE_LABEL = {
  current: "分组数值",
  reference: "对照数值",
  delta: "差值",
  contribution: "贡献",
  rate_effect: "水平效应",
  mix_effect: "结构效应",
  deviation: "拉动幅度",
  weight: "权重",
  reference_weight: "对照权重",
} as const satisfies Partial<Record<keyof AttributionSlice, string>>;
/** A share is of the change a comparison shows, or of the total. */
export const SHARE_LABEL: Record<AttributionMode, string> = {
  change: "占总变化",
  structure: "占总量",
};

export const PROTECTED_REASON = "受隐私保护，不可分解";
export const ORTHOGONAL_DIMENSIONS_NOTE =
  "每个维度各自独立地分解同一个总量（各为 100%），维度之间不能相加，也不能说某个维度解释了总变化的百分之几。";

export interface AttributionSlice {
  /** Group value; `null` is the group of rows without one. */
  key: Scalar;
  /** Whether both sides of a change hold the slice; `active` throughout a structure. */
  status: "active" | "new" | "vanished";
  current: number | null;
  reference?: number | null;
  delta?: number | null;
  /** Part of the total (structure) or of its change; `null` where nothing sums. */
  contribution: number | null;
  /** `contribution` over what it is a part of; `null` where that quotient would mislead. */
  share: number | null;
  /** Change of a ratio through the slice's own rate, and through its weight in the whole. */
  rate_effect?: number;
  mix_effect?: number;
  /** How far the slice pulls a ratio away from its total: weight × (rate − total). */
  deviation?: number;
  /** Share of the ratio's denominator, on each side. */
  weight?: number;
  reference_weight?: number;
}

/**
 * How much a dimension tells about the total, measured over all of its slices. Splitting a slice
 * into parts that behave alike leaves a divergence as it was:
 * - `divergence`: how far the slices pull apart, in the unit of the measure; 0 when all of them
 *   follow the total;
 * - `concentration`: how unevenly an additive total is held, from 0 (evenly) to 1 (by one slice).
 */
export interface AttributionSignal {
  kind: "divergence" | "concentration";
  value: number;
}

export interface DimensionName {
  key: string;
  title: string;
}

type AttributionMeasure = Pick<OutputColumn, "key" | "title" | "quantity" | "value_unit">;

export type AttributionDimension = DimensionName &
  (
    | {
        status: "explained";
        conservation: AttributionConservation;
        /** What the dimension ranks by; `null` where nothing sums. */
        signal: AttributionSignal | null;
        /** Every slice, largest first; a `truncated` record holds only the first of them. */
        slices: AttributionSlice[];
        total_slices: number;
        truncated: boolean;
      }
    /** Some group is below the anonymity threshold, so nothing about the split is shown. */
    | { status: "protected"; reason: string }
    | { status: "skipped"; reason: string }
  );
export type ExplainedDimension = Extract<AttributionDimension, { status: "explained" }>;

export interface AttributionPayload {
  run_id: string;
  /** The card explained; a change explains the comparison the card shows. */
  base_run_id: string;
  mode: AttributionMode;
  title: string;
  trust_badge: TrustBadge;
  /** Scope of the explained total, independent of the base card’s ranking. */
  scope?: string[];
  publication_version: string;
  measure: AttributionMeasure;
  /** Every measure of the card that can be explained. */
  measures: AttributionMeasure[];
  current_label: string;
  reference_label?: string;
  current_total: number;
  reference_total?: number;
  delta?: number;
  /** Explained dimensions by signal, then protected and skipped ones. */
  dimensions: AttributionDimension[];
  /** Dimensions left out by the default cap; naming them explains them. */
  unexplored: DimensionName[];
  /** Dimensions the reader could see when the attribution was made and no longer may. */
  redacted_dimensions?: number;
}

/** What a card handle opens to: a query's card, or the attribution of one. */
export type CardPayload = CrystalBoxPayload | AttributionPayload;
export const isAttribution = (payload: CardPayload): payload is AttributionPayload =>
  isAttributionId(payload.run_id);

/** Dimensions a view already holds to one value, which would show as a single slice. */
export const pinnedDimensions = ({ filters = [] }: ViewSpec): Set<string> =>
  new Set(
    filters
      .filter((f) => f.op === "eq" || (f.op === "in" && f.values.length === 1))
      .map((f) => f.column),
  );

/** Output axes left when this measure is taken alone, after dropping the caller's optional groups. */
export function intrinsicDimensions(payload: CrystalBoxPayload, key: string) {
  const use = own(payload.reading.uses, key);
  const grouping = use && groupingArgument(use);
  if (!grouping || !Array.isArray(grouping.value)) return undefined;
  const required = new Set(grouping.required ?? []);
  const extra = new Set(grouping.value.map(String).filter((dim) => !required.has(dim)));
  return payload.columns.filter((c) => c.role === "dimension" && !extra.has(c.key));
}

/**
 * Numeric measure columns of `payload` that can yield a single total to break down: one point in
 * time, comparable (and paired under the same key when compared), a selectable dimensions
 * parameter with no caller-required grouping axes and whose intrinsic output axes are each pinned
 * to one value, and another groupable dimension left to split by. Execution may still refuse for
 * privacy, permissions or empty rows.
 */
export function explainableMeasures(
  payload: CrystalBoxPayload,
  {
    dimensions = payload.controls?.dimensions ?? [],
  }: { dimensions?: readonly CrystalDimensionOption[] } = {},
): OutputColumn[] {
  if (
    payload.meta.clock_points.length !== 1 ||
    payload.rows.length === 0 ||
    payload.comparison?.comparable === false
  )
    return [];
  const pinned = pinnedDimensions(payload.view_spec);
  const peerFilters =
    payload.comparison?.kind === "peer" && Array.isArray(payload.comparison.slice?.filters)
      ? (payload.comparison.slice.filters as ViewSpec["filters"])
      : undefined;
  const refPinned = peerFilters
    ? pinnedDimensions({ ...payload.view_spec, filters: peerFilters })
    : undefined;
  if (!dimensions.some((d) => d.groupable && !pinned.has(d.key) && !refPinned?.has(d.key)))
    return [];
  return payload.columns.filter((column) => {
    if (column.role !== "measure" || column.scalar !== "number") return false;
    if (payload.comparison) {
      const pair = comparisonPair(payload.comparison, column.key);
      if (!pair || pair.reference.key !== column.key) return false;
    }
    const use = own(payload.reading.uses, column.key);
    if (use && groupingArgument(use)?.required?.length) return false;
    return intrinsicDimensions(payload, column.key)?.every(
      ({ key }) => pinned.has(key) && (!refPinned || refPinned.has(key)),
    );
  });
}

/**
 * Whether a card (or one selected measure of it) looks explainable: one point in time, a clear
 * single total to break down, and a dimension to split it by. The attribution itself may still
 * refuse it for privacy, permissions or an empty total.
 */
export function explainable(
  payload: CrystalBoxPayload,
  options: { dimensions?: readonly CrystalDimensionOption[]; measure?: string } = {},
): boolean {
  const targets = explainableMeasures(payload, options);
  return options.measure !== undefined
    ? targets.some((column) => column.key === options.measure)
    : targets.length > 0;
}

const name = { key: z.string().min(1), title: z.string() };
const AttributionMeasureSchema: z.ZodType<AttributionMeasure> = z.strictObject({
  ...name,
  quantity: QuantityKindSchema.optional(),
  value_unit: ValueUnitSchema.optional(),
});
const optionalNumber = z.number().optional();

const AttributionSliceSchema: z.ZodType<AttributionSlice> = z.strictObject({
  key: ScalarSchema,
  status: z.enum(["active", "new", "vanished"]),
  current: z.number().nullable(),
  reference: z.number().nullable().optional(),
  delta: z.number().nullable().optional(),
  contribution: z.number().nullable(),
  share: z.number().nullable(),
  rate_effect: optionalNumber,
  mix_effect: optionalNumber,
  deviation: optionalNumber,
  weight: optionalNumber,
  reference_weight: optionalNumber,
});

const AttributionDimensionSchema: z.ZodType<AttributionDimension> = z.discriminatedUnion("status", [
  z.strictObject({
    ...name,
    status: z.literal("explained"),
    conservation: z.enum(["additive", "ratio_bennet", "non_partitioning"]),
    signal: z
      .strictObject({
        kind: z.enum(["divergence", "concentration"]),
        value: z.number().min(0),
      })
      .nullable(),
    slices: z.array(AttributionSliceSchema),
    total_slices: z.number().int().min(0),
    truncated: z.boolean(),
  }),
  z.strictObject({ ...name, status: z.literal("protected"), reason: z.string() }),
  z.strictObject({ ...name, status: z.literal("skipped"), reason: z.string() }),
]);

export const AttributionPayloadSchema: z.ZodType<AttributionPayload> = z.strictObject({
  run_id: z.string().startsWith(ATTRIBUTION_ID_PREFIX),
  base_run_id: z.string().min(1),
  mode: z.enum(["change", "structure"]),
  title: z.string(),
  trust_badge: TrustBadgeSchema,
  scope: z.array(z.string()).optional(),
  publication_version: z.string(),
  measure: AttributionMeasureSchema,
  measures: z.array(AttributionMeasureSchema),
  current_label: z.string(),
  reference_label: z.string().optional(),
  current_total: z.number(),
  reference_total: optionalNumber,
  delta: optionalNumber,
  dimensions: z.array(AttributionDimensionSchema),
  unexplored: z.array(z.strictObject(name)),
  redacted_dimensions: z.number().int().min(0).optional(),
});

export const CardPayloadSchema: z.ZodType<CardPayload> = z.union([
  CrystalBoxPayloadSchema,
  AttributionPayloadSchema,
]);
