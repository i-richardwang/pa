import { unwrapJsonInput } from "./json_input.ts";
import { compileHybridUnit } from "./hybrid.ts";
import type { AnalysisUnit } from "./ir.ts";
import { diffDefinitions } from "./diff.ts";
import { logicDigest } from "./digest.ts";
import { pinUnitCalls } from "./lifecycle.ts";
import type { DefinitionDiff } from "../protocol/diff.ts";
import type { Definition } from "../protocol/reading.ts";
import { buildDefinition } from "./definition.ts";
import { checkDefinition } from "./type_checker.ts";
import type { DefinedGraph, DefinitionInput } from "./check_context.ts";
import { diagnostic, KernelError, type OutputColumn } from "../protocol/types.ts";

interface MetricRevisionInput
  extends Pick<
    AnalysisUnit,
    "id" | "version" | "title" | "domain" | "description" | "primary_measure"
  > {
  steps: unknown;
  output?: string;
  params?: unknown;
}
export interface RevisionEnvironment
  extends Pick<DefinitionInput, "catalog" | "policy" | "viewer" | "registry" | "manifest"> {
  prev?: AnalysisUnit;
  parent?: AnalysisUnit;
  /** Runs on the pinned IR before `checkDefinition` so callers can gate `call` targets first. */
  admitCallRefs?: (unit: AnalysisUnit) => void;
}

export interface MetricRevision {
  unit: AnalysisUnit;
  columns: OutputColumn[];
  reading: Definition;
  /** Against `parent`, where the viewer may read it. */
  diff?: DefinitionDiff;
}

export function compileMetricRevision(
  input: MetricRevisionInput,
  env: RevisionEnvironment,
): MetricRevision {
  const { prev, parent } = env;
  const { steps, params } = input;
  if (parent && parent.status !== "certified")
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "未找到可用的官方指标", "用 catalog 查看官方指标"),
    ]);
  const written = pinUnitCalls(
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
  env.admitCallRefs?.(written);
  const { catalog, policy, viewer, manifest, registry } = env;
  const context = { catalog, policy, viewer, manifest, registry, require_aggregated: true };
  const check = (unit: AnalysisUnit): DefinedGraph => {
    const result = checkDefinition({ ...context, unit });
    if (!result.ok) throw new KernelError(result.diagnostics);
    return result.checked;
  };
  let checked = check({
    ...written,
    ...(parent && {
      status: "derived" as const,
      lineage: { parent_id: parent.id, parent_version: parent.version },
    }),
  });
  // Of several measures, a recipe that does not say answers with the one it answered with before.
  if (!checked.unit.primary_measure) {
    const measures = checked.output_columns.filter((c) => c.role === "measure").map((c) => c.key);
    const primary_measure = [prev, parent]
      .map((u) => u?.primary_measure)
      .find((key) => key !== undefined && measures.includes(key));
    if (primary_measure) checked = check({ ...checked.unit, primary_measure });
  }
  const digest = (unit: AnalysisUnit) => logicDigest(unit, registry, catalog);
  if (parent && digest(parent) === digest(checked.unit))
    throw new KernelError([
      diagnostic(
        "LIFECYCLE_INVALID",
        "",
        "提交的计算逻辑与官方指标完全一致，无需派生",
        "请直接用 query 引用该官方指标",
      ),
    ]);
  const original = parent && checkDefinition({ ...context, unit: parent });
  const diff = original?.ok ? diffDefinitions(original.checked, checked, registry) : undefined;
  return {
    unit: checked.unit,
    columns: checked.output_columns,
    reading: buildDefinition(checked),
    ...(diff && { diff }),
  };
}
