import { z } from "zod";
import {
  AnalysisUnitSchema,
  RowInvariantSchema,
  TableInvariantSchema,
  USER_IDENT_RE,
  type GraphNode,
} from "./ir.ts";

export const TIME_KEYS = ["time", "at", "during", "latest_on_or_before"];
export const STEP_KEYS: Record<string, string[]> = {
  scan: ["source", ...TIME_KEYS, "alias_org_context"],
  survey_summarize: [
    "source",
    ...TIME_KEYS,
    "where",
    "answer_derive",
    "by",
    "group_by",
    "measures",
    "alias_org_context",
  ],
  attach_survival: [
    "from",
    "input",
    "source",
    ...TIME_KEYS,
    "entity_col",
    "extra_on",
    "right_prefix",
    "prefix",
    "horizon_guard",
  ],
  call: ["unit_id", "version", "args"],
  filter: ["from", "input", "where", "predicate"],
  select: ["from", "input", "cols", "columns"],
  derive: ["from", "input", "cols", "columns"],
  dedupe: ["from", "input", "by", "partition_by", "order", "order_by", "keep"],
  join: [
    "left",
    "right",
    "on",
    "right_prefix",
    "prefix",
    "org_attribution",
    "horizon_guard",
    "join_type",
    "type",
  ],
  window: ["from", "input", "by", "partition_by", "order", "order_by", "functions"],
  aggregate: ["from", "input", "by", "group_by", "measures"],
  union: ["inputs", "mode"],
  sort_limit: ["from", "input", "order", "order_by", "limit"],
};
export const JOIN_OPS: Record<string, JoinKind> = {
  left_join: "left",
  full_join: "full",
  inner_join: "inner",
  semi_join: "semi",
  anti_join: "anti",
};
export type JoinKind = Extract<GraphNode, { op: "join" }>["join_type"];
export const STEP_OPS = [
  ...Object.keys(STEP_KEYS).filter((k) => k !== "join"),
  ...Object.keys(JOIN_OPS),
];

/** The browser checks the transport shape. Expression and graph validation belong to compilation. */
export const HybridUnitSchema = AnalysisUnitSchema.omit({ nodes: true }).extend({
  steps: z
    .array(
      z.looseObject({
        id: z.string().regex(USER_IDENT_RE),
        op: z.enum(STEP_OPS),
        label: z.string().optional(),
      }),
    )
    .min(1),
  invariants: z
    .array(
      z.discriminatedUnion("scope", [
        TableInvariantSchema,
        RowInvariantSchema.extend({
          expr: z.union([RowInvariantSchema.shape.expr, z.string().min(1)]),
        }),
      ]),
    )
    .optional(),
});
