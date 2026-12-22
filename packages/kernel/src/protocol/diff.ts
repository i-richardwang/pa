import { z } from "zod";

export type DiffCategory =
  | "filter"
  | "join"
  | "derive"
  | "measure"
  | "group_by"
  | "org_attribution"
  | "param"
  | "time_binding"
  | "output"
  | "node";

export interface UnitDiffEntry {
  change: "added" | "removed" | "modified";
  category: DiffCategory;
  node_id: string;
  description: string;
  /** Canonical node or param definition before / after the change. */
  before?: unknown;
  after?: unknown;
  /** Right-branch node of an inserted join, summarized in that join's entry. */
  group_with?: string;
  /** Downstream consumers rewired directly to consume this inserted refinement node. */
  rewired?: { node_id: string; before_inputs: string[]; after_inputs: string[] }[];
}

export interface UnitDiff {
  base: { id: string; version: string; title: string };
  entries: UnitDiffEntry[];
  unchanged_steps: number;
  summary: string;
}

export interface DiffSummary {
  base: UnitDiff["base"];
  changed: boolean;
  summary: string;
  changes: UnitDiffEntry[];
  unchanged_steps: number;
}

export const DiffSummarySchema: z.ZodType<DiffSummary> = z.strictObject({
  base: z.strictObject({ id: z.string(), version: z.string(), title: z.string() }),
  changed: z.boolean(),
  summary: z.string(),
  changes: z.array(
    z.strictObject({
      change: z.enum(["added", "removed", "modified"]),
      category: z.enum([
        "filter",
        "join",
        "derive",
        "measure",
        "group_by",
        "org_attribution",
        "param",
        "time_binding",
        "output",
        "node",
      ]),
      node_id: z.string(),
      description: z.string(),
      before: z.unknown().optional(),
      after: z.unknown().optional(),
      group_with: z.string().optional(),
      rewired: z
        .array(
          z.strictObject({
            node_id: z.string(),
            before_inputs: z.array(z.string()),
            after_inputs: z.array(z.string()),
          }),
        )
        .optional(),
    }),
  ),
  unchanged_steps: z.number().int().min(0),
});
