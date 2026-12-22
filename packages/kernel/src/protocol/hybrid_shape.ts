import { z } from "zod";
import {
  DomainSchema,
  IDENT_RE,
  IdentSchema,
  ParamDefSchema,
  TrustBadgeSchema,
} from "./schema_primitives.ts";

export const JOIN_STEP_OPS = [
  "left_join",
  "full_join",
  "inner_join",
  "semi_join",
  "anti_join",
] as const;
export const STEP_OPS = [
  "scan",
  "survey_summarize",
  "attach_survival",
  "call",
  "filter",
  "select",
  "derive",
  "dedupe",
  "window",
  "aggregate",
  "union",
  "sort_limit",
  ...JOIN_STEP_OPS,
] as const;

/** A card's unit recipe as it crosses the wire. Step bodies are validated where they compile. */
export const HybridUnitSchema = z.strictObject({
  id: IdentSchema,
  title: z.string().min(1),
  description: z.string().optional(),
  domain: DomainSchema.optional(),
  primary_measure: IdentSchema.optional(),
  version: z.string().min(1),
  status: TrustBadgeSchema,
  space: z.enum(["personal", "project", "certified"]),
  params: z.array(ParamDefSchema),
  steps: z
    .array(
      z.looseObject({
        id: z.string().regex(IDENT_RE),
        op: z.enum(STEP_OPS),
        label: z.string().optional(),
      }),
    )
    .min(1),
  output: z.string().regex(IDENT_RE),
  lineage: z
    .strictObject({
      parent_id: IdentSchema,
      parent_version: z.string().min(1),
      patch_summary: z.array(z.string()).optional(),
    })
    .optional(),
});
