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
import { compactDiff } from "./agent_format.ts";
import { readable, rejectArchivedMetric, requireMetric } from "./discovery.ts";
import { recipeInput } from "./inputs.ts";
import type { RequestContext } from "./request_context.ts";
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
  sample_params: z.record(IdentSchema, z.unknown()).optional(),
});

type Revision = Parameters<typeof compileMetricRevision>;

/** Compiles a submitted definition against everything its author may use in one. */
function compileFor(
  ctx: RequestContext,
  input: Revision[0],
  lineage: Pick<Revision[1], "prev" | "parent">,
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
  return compiled;
}

/**
 * `unit` as a recipe nobody named. Its id is derived from everything else the unit holds, so equal
 * recipes share one.
 */
export function unnamedRecipe({ id: _, ...content }: AnalysisUnit): AnalysisUnit {
  const hash = createHash("sha256").update(canonical(content)).digest("hex");
  return { ...content, id: `metric_${hash.slice(0, 8)}` };
}

/** Compiles a recipe nobody named; `args` are the values this query gives its parameters. */
export function compileRecipe(
  ctx: RequestContext,
  { based_on, ...recipe }: z.output<typeof recipeInput>,
  args?: Record<string, unknown>,
): AnalysisUnit {
  const parent = based_on && requireMetric(ctx, based_on.unit_id, based_on.version);
  const { unit } = compileFor(
    ctx,
    // A reserved id: whatever the recipe calls, it cannot be calling itself.
    { ...recipe, id: "metric_00000000", version: "draft", sample_params: args },
    { parent },
  );
  return unnamedRecipe(unit);
}

export function compileMetric(
  ctx: RequestContext,
  raw: unknown,
  identity: (hint?: string) => { id: string; version: string },
) {
  const { metric_id, based_on, ...input } = defineInput.parse(unwrapJsonInput(raw, "input"));
  if (metric_id) rejectArchivedMetric(ctx, metric_id);
  const target = identity(metric_id);
  const existing = ctx.registry.resolve(target.id);
  const prev = existing?.space === "personal" ? existing : undefined;
  let parent: AnalysisUnit | undefined;
  if (based_on) parent = requireMetric(ctx, based_on.unit_id, based_on.version);
  else if (based_on === undefined && prev?.status === "derived" && prev.lineage) {
    const { parent_id, parent_version } = prev.lineage;
    const original = ctx.registry.resolve(parent_id, parent_version);
    if (original?.status === "certified" && readable(ctx, original)) parent = original;
  }
  const { unit, columns, caliber, diff } = compileFor(
    ctx,
    { ...input, ...target },
    { prev, parent },
  );
  const { id, version, status, title, domain, primary_measure } = unit;
  return {
    unit,
    result: {
      ok: true as const,
      metric_id: id,
      version,
      status,
      title,
      domain,
      primary_measure,
      params: unit.params,
      columns,
      caliber_preview: caliber,
      ...(diff && { diff: compactDiff(diff) }),
    },
  };
}
export type DefinitionResult = ReturnType<typeof compileMetric>["result"];
