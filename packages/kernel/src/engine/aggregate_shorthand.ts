import {
  AggregateShorthandSchema,
  type AggregateShorthand,
  type CanonicalHybridUnit,
} from "../protocol/hybrid_shape.ts";
import { diagnostic, KernelError } from "../protocol/types.ts";
import { expandAggregateSteps } from "./hybrid.ts";
import type { AnalysisUnit } from "./ir.ts";
import { syntax, unwrapJsonInput } from "./json_input.ts";
import {
  compileMetricRevision,
  type MetricRevision,
  type RevisionEnvironment,
} from "./metric_revision.ts";
import { extractPolicy, policyMeet } from "./policy.ts";

export interface ExpandAggregateOptions {
  id?: string;
  version?: string;
  description?: string;
  domain?: string;
  status?: CanonicalHybridUnit["status"];
  space?: CanonicalHybridUnit["space"];
  lineage?: CanonicalHybridUnit["lineage"];
}

export interface CompileAggregateInput
  extends Pick<AnalysisUnit, "id" | "version" | "domain" | "description"> {
  aggregate: unknown;
}

export function parseAggregateShorthand(input: unknown): AggregateShorthand {
  const raw = unwrapJsonInput(input, "aggregate");
  const parsed = AggregateShorthandSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.path.join(".");
    const hint =
      path === "time"
        ? 'time 为必填时间绑定，例如 "at(clock)" 或 "during(start_of_year(clock), clock)"'
        : path.startsWith("measures")
          ? "measures 须至少包含 1 个结构化度量，每个度量显式声明 op（如 count、count_distinct、sum、avg、safe_ratio）"
          : "请检查 aggregate 的 title、source、time、where、measures、based_on、primary_measure 字段";
    throw syntax("", `aggregate 简写字段「${path || "(root)"}」不合法：${issue.message}`, hint);
  }
  return parsed.data;
}

function expandParsedAggregate(
  parsed: AggregateShorthand,
  options: ExpandAggregateOptions = {},
): CanonicalHybridUnit {
  const { title, source, time, where, measures, primary_measure } = parsed;
  const measureKeys = Object.keys(measures);
  const resolvedPrimary =
    primary_measure ?? (measureKeys.length === 1 ? measureKeys[0] : undefined);
  const steps = expandAggregateSteps({ source, time, where, measures });
  return {
    id: options.id ?? "draft_query",
    title,
    ...(options.description !== undefined && { description: options.description }),
    ...(options.domain !== undefined && { domain: options.domain }),
    ...(resolvedPrimary !== undefined && { primary_measure: resolvedPrimary }),
    version: options.version ?? "1",
    status: options.status ?? "draft",
    space: options.space ?? "personal",
    params: [],
    steps,
    output: steps.at(-1)!.id,
    ...(options.lineage !== undefined && { lineage: options.lineage }),
  };
}

/** Mechanically desugars a single-source aggregate shorthand into a standard Hybrid unit. */
export function expandAggregateShorthand(
  input: unknown,
  options: ExpandAggregateOptions = {},
): CanonicalHybridUnit {
  return expandParsedAggregate(parseAggregateShorthand(input), options);
}

/**
 * Desugars a single-source aggregate shorthand and runs it through the standard metric revision
 * compiler and governance pipeline.
 */
export function compileAggregateShorthand(
  input: CompileAggregateInput,
  env: RevisionEnvironment,
): MetricRevision {
  const parsed = parseAggregateShorthand(input.aggregate);
  const expanded = expandParsedAggregate(parsed, {
    id: input.id,
    version: input.version,
    domain: input.domain,
    description: input.description,
  });
  const inlinePolicy = extractPolicy(env.catalog);
  const policy = env.policy ? policyMeet(inlinePolicy, env.policy) : inlinePolicy;
  let parent = env.parent;
  if (!parent && parsed.based_on) {
    parent = env.registry.resolve(parsed.based_on.unit_id, parsed.based_on.version);
    if (!parent)
      throw new KernelError([
        diagnostic("REFERENCE_UNKNOWN", "", "未找到可用的官方指标", "用 catalog 查看官方指标"),
      ]);
  }
  return compileMetricRevision(
    {
      id: expanded.id,
      version: expanded.version,
      title: expanded.title,
      domain: expanded.domain,
      description: expanded.description,
      primary_measure: expanded.primary_measure,
      steps: expanded.steps,
      output: expanded.output,
    },
    { ...env, policy, ...(parent !== env.parent && { parent }) },
  );
}
