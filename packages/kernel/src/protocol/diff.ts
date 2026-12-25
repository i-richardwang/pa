import { z } from "zod";
import {
  CanonicalHybridStepSchema,
  MeasureOpSchema,
  type CanonicalHybridStep,
} from "./hybrid_shape.ts";
import {
  FieldSchema,
  MetricRefSchema,
  NamedColumnSchema,
  RowStepSchema,
  SiteSchema,
  TermSchema,
} from "./reading.ts";
import type { Field, Figure, MetricRef, NamedColumn, RowStep, Site, Term } from "./reading.ts";
import {
  ParamDefSchema,
  ValueUnitSchema,
  type ParamDef,
  type ValueUnit,
} from "./schema_primitives.ts";

/**
 * How far two units are apart. `calculation`: other numbers may come out. `interface`: the same
 * numbers under other parameters or another primary measure. `wording`: nothing but names, or calls
 * of another version that computes the same. `identical`: nothing at all.
 */
const EquivalenceSchema = z.enum(["identical", "wording", "interface", "calculation"]);
export type Equivalence = z.infer<typeof EquivalenceSchema>;

/** What an aggregate computes out of its rows, its condition aside. */
type Aggregate = Pick<Figure, "fn" | "of" | "of_b" | "quantile">;
const AggregateSchema: z.ZodType<Aggregate> = z.strictObject({
  fn: MeasureOpSchema,
  of: TermSchema.optional(),
  of_b: TermSchema.optional(),
  quantile: z.number().optional(),
});

/** One place where two definitions part ways. A side that has nothing there leaves it out. */
export type ChangedPart =
  | { part: "formula"; before?: Term; after?: Term }
  | { part: "value_unit"; before?: ValueUnit; after?: ValueUnit }
  | { part: "aggregate"; before: Aggregate; after: Aggregate }
  /** One condition among those joined by AND, of an aggregate or of a filter step. */
  | { part: "condition"; before?: Term; after?: Term }
  /** A step that decides which rows are summed up. */
  | { part: "rows"; before?: RowStep; after?: RowStep }
  /** A step aggregated rows pass on their way out. */
  | { part: "result"; before?: RowStep; after?: RowStep }
  | { part: "field"; before?: Field; after?: Field }
  | { part: "grouping"; before: NamedColumn[]; after: NamedColumn[] };

/** A name the change reaches: the measure itself, or with `figure` one figure in its formula. */
export interface Affected {
  measure: string;
  figure?: string;
  /** It goes by the name it had, though it now computes something else. */
  name_kept: boolean;
}
export type DefinitionChange = ChangedPart & {
  /** The step it was written in, on the side that still has it. */
  step?: Site;
  affects: Affected[];
};
const change = {
  step: SiteSchema.optional(),
  affects: z.array(
    z.strictObject({
      measure: z.string(),
      figure: z.string().optional(),
      name_kept: z.boolean(),
    }),
  ),
};
const terms = { before: TermSchema.optional(), after: TermSchema.optional() };
const steps = { before: RowStepSchema.optional(), after: RowStepSchema.optional() };
const DefinitionChangeSchema: z.ZodType<DefinitionChange> = z.discriminatedUnion("part", [
  z.strictObject({ ...change, part: z.literal("formula"), ...terms }),
  z.strictObject({
    ...change,
    part: z.literal("value_unit"),
    before: ValueUnitSchema.optional(),
    after: ValueUnitSchema.optional(),
  }),
  z.strictObject({
    ...change,
    part: z.literal("aggregate"),
    before: AggregateSchema,
    after: AggregateSchema,
  }),
  z.strictObject({ ...change, part: z.literal("condition"), ...terms }),
  z.strictObject({ ...change, part: z.literal("rows"), ...steps }),
  z.strictObject({ ...change, part: z.literal("result"), ...steps }),
  z.strictObject({
    ...change,
    part: z.literal("field"),
    before: FieldSchema.optional(),
    after: FieldSchema.optional(),
  }),
  z.strictObject({
    ...change,
    part: z.literal("grouping"),
    before: z.array(NamedColumnSchema),
    after: z.array(NamedColumnSchema),
  }),
]);

/** A step written differently on the two sides, whole, in canonical Hybrid. */
export interface StepChange {
  site: Site;
  before?: CanonicalHybridStep;
  after?: CanonicalHybridStep;
}
const StepChangeSchema: z.ZodType<StepChange> = z.strictObject({
  site: SiteSchema,
  before: CanonicalHybridStepSchema.optional(),
  after: CanonicalHybridStepSchema.optional(),
});

const ParamChangeSchema = z.strictObject({
  name: z.string(),
  before: ParamDefSchema.optional(),
  after: ParamDefSchema.optional(),
});
export interface ParamChange {
  name: string;
  before?: ParamDef;
  after?: ParamDef;
}

/** A call that reads another version of the same unit. */
const PinChangeSchema = z.strictObject({
  step_id: z.string(),
  unit_id: z.string(),
  before: z.string(),
  after: z.string(),
});
export type PinChange = z.infer<typeof PinChangeSchema>;

const MetadataChangeSchema = z.strictObject({
  field: z.enum(["title", "description", "domain"]),
  before: z.string().optional(),
  after: z.string().optional(),
});
export type MetadataChange = z.infer<typeof MetadataChangeSchema>;

/** Names of the measures, figures, uses and fields that `changes` mention, by key. */
const LabelsSchema = z.record(z.string(), z.string());

export interface DefinitionDiff {
  base: MetricRef;
  head: MetricRef;
  equivalence: Equivalence;
  /** What changed in what is computed; empty unless `equivalence` is `calculation`. */
  changes: DefinitionChange[];
  labels: { base: Record<string, string>; head: Record<string, string> };
  /** What changed in how it is written. A call both sides leave alone stays folded. */
  steps: StepChange[];
  unchanged_steps: number;
  params: ParamChange[];
  /** The measure each answers with, where they differ. */
  primary_measure?: { before?: string; after?: string };
  pins: PinChange[];
  metadata?: MetadataChange[];
}
export const DefinitionDiffSchema: z.ZodType<DefinitionDiff> = z.strictObject({
  base: MetricRefSchema,
  head: MetricRefSchema,
  equivalence: EquivalenceSchema,
  changes: z.array(DefinitionChangeSchema),
  labels: z.strictObject({ base: LabelsSchema, head: LabelsSchema }),
  steps: z.array(StepChangeSchema),
  unchanged_steps: z.number().int().min(0),
  params: z.array(ParamChangeSchema),
  primary_measure: z
    .strictObject({ before: z.string().optional(), after: z.string().optional() })
    .optional(),
  pins: z.array(PinChangeSchema),
  metadata: z.array(MetadataChangeSchema).min(1).optional(),
});

/** How one derived metric of a view departs from its official parent. */
export interface MetricChange {
  /** The call of the metric, `site.step` of each `MetricUse` it stands behind. */
  use_id: string;
  unit_id: string;
  title: string;
  diff: DefinitionDiff;
}
export const MetricChangeSchema: z.ZodType<MetricChange> = z.strictObject({
  use_id: z.string(),
  unit_id: z.string(),
  title: z.string(),
  diff: DefinitionDiffSchema,
});
