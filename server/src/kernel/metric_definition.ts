import {
  compileMetricRevision,
  DomainSchema,
  unwrapJsonInput,
  IDENT_RE,
  type AnalysisUnit,
} from "@pa/kernel";
import { z } from "zod";
import { compactDiff } from "./agent_format.ts";
import { readable, rejectArchivedMetric, requireMetric } from "./discovery.ts";
import type { RequestContext } from "./request_context.ts";
import { WHOLE_GRANT } from "./viewer_adapter.ts";
const ident = z.string().regex(IDENT_RE);
const list = z.union([z.array(z.record(z.string(), z.unknown())), z.string()]);
export const defineInput = z.strictObject({
  metric_id: ident.optional().describe("已有个人指标 ID 表示修订，否则作为新 ID 前缀"),
  title: z.string().trim().min(1).max(200),
  domain: DomainSchema.optional(),
  primary_measure: ident.optional(),
  description: z.string().max(2000).optional(),
  based_on: z
    .strictObject({ unit_id: ident, version: z.string().optional() })
    .nullable()
    .optional()
    .describe("省略时延续已有派生血缘，null 解除派生"),
  steps: list,
  output: ident.optional(),
  params: list.optional(),
  sample_params: z.record(ident, z.unknown()).optional(),
});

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
  const { unit, columns, caliber, diff } = compileMetricRevision(
    { ...input, ...target },
    {
      prev,
      parent,
      registry: ctx.registry,
      catalog: ctx.pkg.catalog,
      policy: ctx.policy,
      viewer: ctx.analysisFor(WHOLE_GRANT),
      manifest: ctx.pkg.manifest,
    },
  );
  for (const node of unit.nodes) if (node.op === "call") rejectArchivedMetric(ctx, node.unit_id);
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
