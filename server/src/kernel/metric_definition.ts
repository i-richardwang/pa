import {
  compileHybridUnit,
  diagnostic,
  diffUnits,
  DomainSchema,
  KernelError,
  narrateGraph,
  pinUnitCalls,
  summarizeDiff,
  unwrapJsonInput,
  USER_IDENT_RE,
  type AnalysisUnit,
  type DiffSummary,
} from "@pa/kernel";
import { z } from "zod";
import { compactDiff } from "./agent_format.ts";
import { checkMetric, readable, requireMetric } from "./discovery.ts";
import type { RequestContext } from "./service.ts";
const ident = z.string().regex(USER_IDENT_RE);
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
  const { metric_id, based_on, steps, params, sample_params, ...input } = defineInput.parse(
    unwrapJsonInput(raw, "input"),
  );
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
  if (parent && parent.status !== "certified")
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "未找到可用的官方指标", "用 catalog 查看官方指标"),
    ]);
  const unit: AnalysisUnit = pinUnitCalls(
    compileHybridUnit({
      ...input,
      domain: input.domain ?? prev?.domain ?? parent?.domain,
      description: input.description ?? prev?.description,
      ...target,
      steps: unwrapJsonInput(steps, "steps"),
      params:
        params === undefined
          ? (prev?.params ?? parent?.params ?? [])
          : unwrapJsonInput(params, "params"),
    }),
    ctx.registry,
  );
  let check = checkMetric(ctx, unit, sample_params);
  if (!check.ok) throw new KernelError(check.diagnostics);
  if (unit.primary_measure === undefined) {
    const measures = check.checked.output_columns.filter((c) => c.role === "measure");
    const primary =
      measures.find((c) => c.key === prev?.primary_measure) ??
      measures.find((c) => c.key === parent?.primary_measure) ??
      (measures.length === 1 ? measures[0] : undefined);
    if (primary) {
      unit.primary_measure = primary.key;
      check = checkMetric(ctx, unit, sample_params);
      if (!check.ok) throw new KernelError(check.diagnostics);
    }
  }
  let diff: DiffSummary | undefined;
  if (parent) {
    diff = summarizeDiff(diffUnits(parent, unit, ctx.registry));
    if (!diff.changed)
      throw new KernelError([
        diagnostic(
          "LIFECYCLE_INVALID",
          "",
          "提交的计算逻辑与官方指标完全一致，无需派生",
          "请直接用 query 引用该官方指标",
        ),
      ]);
    unit.status = "derived";
    unit.lineage = {
      parent_id: parent.id,
      parent_version: parent.version,
      patch_summary: diff.changes.map((e) => e.description),
    };
  }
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
      columns: check.checked.output_columns,
      caliber_preview: narrateGraph(check.checked).caliber,
      ...(diff && { diff: compactDiff(diff) }),
    },
  };
}
export type DefinitionResult = ReturnType<typeof compileMetric>["result"];
