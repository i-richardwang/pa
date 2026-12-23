import { unwrapJsonInput } from "./json_input.ts";
import { compileHybridUnit } from "./hybrid.ts";
import type { AnalysisUnit } from "./ir.ts";
import { diffUnits, pinUnitCalls, summarizeDiff } from "./lifecycle.ts";
import type { DiffSummary } from "../protocol/diff.ts";
import { narrateGraph } from "./narrator.ts";
import { typeCheck } from "./type_checker.ts";
import type { CheckInput } from "./check_context.ts";
import { diagnostic, KernelError } from "../protocol/types.ts";

interface MetricRevisionInput
  extends Pick<
    AnalysisUnit,
    "id" | "version" | "title" | "domain" | "description" | "primary_measure"
  > {
  steps: unknown;
  output?: string;
  params?: unknown;
  sample_params?: Record<string, unknown>;
}
interface RevisionEnvironment
  extends Pick<CheckInput, "catalog" | "policy" | "viewer" | "registry" | "manifest"> {
  prev?: AnalysisUnit;
  parent?: AnalysisUnit;
}

export function compileMetricRevision(input: MetricRevisionInput, env: RevisionEnvironment) {
  const { prev, parent } = env;
  const { steps, params } = input;
  if (parent && parent.status !== "certified")
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "未找到可用的官方指标", "用 catalog 查看官方指标"),
    ]);
  const unit: AnalysisUnit = pinUnitCalls(
    compileHybridUnit({
      id: input.id,
      version: input.version,
      title: input.title,
      primary_measure: input.primary_measure,
      output: input.output,
      domain: input.domain ?? prev?.domain ?? parent?.domain,
      description: input.description ?? prev?.description,
      steps: unwrapJsonInput(steps, "steps"),
      params:
        params === undefined
          ? (prev?.params ?? parent?.params ?? [])
          : unwrapJsonInput(params, "params"),
    }),
    env.registry,
  );
  function checkMetric() {
    return typeCheck({
      catalog: env.catalog,
      policy: env.policy,
      viewer: env.viewer,
      manifest: env.manifest,
      registry: env.registry,
      unit,
      params: input.sample_params,
      clock: { kind: "latest" },
      require_aggregated: true,
    });
  }
  let check = checkMetric();
  if (!check.ok) throw new KernelError(check.diagnostics);
  if (unit.primary_measure === undefined) {
    const measures = check.checked.output_columns.filter((c) => c.role === "measure");
    const primary =
      measures.find((c) => c.key === prev?.primary_measure) ??
      measures.find((c) => c.key === parent?.primary_measure) ??
      (measures.length === 1 ? measures[0] : undefined);
    if (primary) {
      unit.primary_measure = primary.key;
      check = checkMetric();
      if (!check.ok) throw new KernelError(check.diagnostics);
    }
  }
  let diff: DiffSummary | undefined;
  if (parent) {
    diff = summarizeDiff(diffUnits(parent, unit, env.registry, env.catalog));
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
    // The checked graph snapshots the unit, and the caliber narrates its status and lineage.
    check = checkMetric();
    if (!check.ok) throw new KernelError(check.diagnostics);
  }
  return {
    unit,
    columns: check.checked.output_columns,
    caliber: narrateGraph(check.checked).caliber,
    diff,
  };
}
