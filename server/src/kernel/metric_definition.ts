import {
  compileHybridUnit,
  diagnostic,
  diffUnits,
  DomainSchema,
  KernelError,
  narrateGraph,
  pinUnitCalls,
  summarizeDiff,
  typeCheck,
  unwrapJsonInput,
  USER_IDENT_RE,
  type AnalysisUnit,
  type DiffSummary,
} from "@pa/kernel";
import { z } from "zod";
import { requireMetric } from "./discovery.ts";
import type { RequestContext } from "./service.ts";
const ident = z.string().regex(USER_IDENT_RE);
const list = z.union([z.array(z.record(z.string(), z.unknown())), z.string()]);
export const defineInput = z.strictObject({
  metric_id: ident.optional().describe("已有个人指标 ID 表示修订，否则作为新 ID 前缀"),
  title: z.string().trim().min(1).max(200),
  domain: DomainSchema.optional(),
  primary_measure: ident.optional(),
  description: z.string().max(2000).optional(),
  based_on: z.strictObject({ unit_id: ident, version: z.string().optional() }).optional(),
  steps: list,
  output: ident.optional(),
  params: list.optional(),
});

export function compileMetric(
  ctx: RequestContext,
  raw: unknown,
  identity: (hint?: string) => { id: string; version: string },
) {
  const { metric_id, based_on, steps, params, ...input } = defineInput.parse(
    unwrapJsonInput(raw, "input"),
  );
  const unit: AnalysisUnit = pinUnitCalls(
    compileHybridUnit({
      ...input,
      ...identity(metric_id),
      steps: unwrapJsonInput(steps, "steps"),
      params: params === undefined ? [] : unwrapJsonInput(params, "params"),
    }),
    ctx.registry,
  );
  let diff: DiffSummary | undefined;
  if (based_on) {
    const parent = requireMetric(ctx, based_on.unit_id, based_on.version);
    if (parent.status !== "certified")
      throw new KernelError([
        diagnostic("REFERENCE_UNKNOWN", "", "未找到可用的官方指标", "用 catalog 查看官方指标"),
      ]);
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
  const check = typeCheck({
    unit,
    catalog: ctx.pkg.catalog,
    policy: ctx.policy,
    registry: ctx.registry,
    viewer: ctx.analysis,
    clock: { kind: "latest" },
    manifest: ctx.pkg.manifest,
    params: {},
    plugin_ids: [],
    require_aggregated: true,
  });
  if (!check.ok) throw new KernelError(check.diagnostics);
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
      ...(diff && { diff }),
    },
  };
}
export type DefinitionResult = ReturnType<typeof compileMetric>["result"];
