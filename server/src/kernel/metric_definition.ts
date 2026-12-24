import { createHash } from "node:crypto";
import {
  type AnalysisUnit,
  compileMetricRevision,
  DomainSchema,
  IdentSchema,
  isSyntheticMetricId,
  unwrapJsonInput,
} from "@pa/kernel";
import { canonical } from "@pa/kernel/protocol";
import { z } from "zod";
import {
  admitMetric,
  type ReadableUnit,
  readable,
  rejectArchivedMetric,
  requireMetric,
} from "./discovery.ts";
import { recipeInput } from "./inputs.ts";
import { parentOf } from "./metric_reading.ts";
import type { RequestContext } from "./request_context.ts";
import { FIRST_VERSION } from "./unit_repository.ts";
import { WHOLE_GRANT } from "./viewer_adapter.ts";

const { title, steps, output, params, based_on, primary_measure } = recipeInput.shape;
export const defineInput = z.strictObject({
  metric_id: IdentSchema.refine(
    (id) => !isSyntheticMetricId(id),
    "metric_ 加 8 位十六进制是临时配方的标识，请使用业务指标标识",
  )
    .optional()
    .describe("已有个人指标 ID 表示修订，否则作为新 ID 前缀"),
  title,
  domain: DomainSchema.optional(),
  primary_measure,
  description: z.string().max(2000).optional(),
  based_on: based_on
    .unwrap()
    .nullable()
    .optional()
    .describe("省略时延续已有派生血缘，null 解除派生"),
  steps,
  output,
  params: params.unwrap().optional(),
});

/** The reserved id of a definition that has none yet: whatever it calls, it cannot be itself. */
const UNNAMED = "metric_00000000";

/**
 * Compiles a submitted definition against everything its author may use in one. What it takes over
 * from an earlier version or a parent, it takes from one the author may read now.
 */
function compileFor(
  ctx: RequestContext,
  input: Parameters<typeof compileMetricRevision>[0],
  lineage: { prev?: ReadableUnit; parent?: ReadableUnit },
) {
  const compiled = compileMetricRevision(input, {
    ...lineage,
    registry: ctx.registry,
    catalog: ctx.pkg.catalog,
    policy: ctx.policy,
    viewer: ctx.analysisFor(WHOLE_GRANT),
    manifest: ctx.pkg.manifest,
  });
  for (const node of compiled.unit.nodes)
    if (node.op === "call") rejectArchivedMetric(ctx, node.unit_id);
  return { ...admitMetric(ctx, compiled.unit), columns: compiled.columns };
}

/**
 * `unit` as a recipe nobody named. Its id is derived from everything else the unit holds, so equal
 * recipes share one.
 */
export function unnamedRecipe({ id: _, ...content }: AnalysisUnit): AnalysisUnit {
  const hash = createHash("sha256").update(canonical(content)).digest("hex");
  return { ...content, id: `metric_${hash.slice(0, 8)}` };
}

/** Compiles a recipe nobody named. */
export function compileRecipe(
  ctx: RequestContext,
  { based_on, ...recipe }: z.output<typeof recipeInput>,
): AnalysisUnit {
  const parent = based_on && requireMetric(ctx, based_on.unit_id, based_on.version);
  const { unit } = compileFor(ctx, { ...recipe, id: UNNAMED, version: "draft" }, { parent });
  return unnamedRecipe(unit);
}

/**
 * Compiles a definition its author names: the next version of their own metric `metric_id`, or a
 * new metric that has no id until it is registered. `nextVersion` tells the two apart. A version the
 * author may no longer read keeps its id and number and nothing else: the next one stands on its
 * own, and there is no `prev` to tell it apart from.
 */
export function compileMetric(
  ctx: RequestContext,
  raw: unknown,
  nextVersion: (id: string) => string | undefined,
) {
  const { metric_id, based_on, ...input } = defineInput.parse(unwrapJsonInput(raw, "input"));
  if (metric_id) rejectArchivedMetric(ctx, metric_id);
  const revision = metric_id && nextVersion(metric_id);
  const existing = revision ? ctx.registry.resolve(metric_id) : undefined;
  const prev = existing?.space === "personal" && readable(ctx, existing) ? existing : undefined;
  let parent: ReadableUnit | undefined;
  if (based_on) parent = requireMetric(ctx, based_on.unit_id, based_on.version);
  else if (based_on === undefined && prev?.status === "derived") parent = parentOf(ctx, prev);
  const compiled = compileFor(
    ctx,
    { ...input, id: revision ? metric_id : UNNAMED, version: revision || FIRST_VERSION },
    { prev, parent },
  );
  return { ...compiled, metric_id, revised: !!revision, prev, parent };
}
