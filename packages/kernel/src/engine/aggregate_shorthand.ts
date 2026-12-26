import {
  AggregateShorthandSchema,
  type AggregateShorthand,
  type CanonicalHybridStep,
  type CanonicalHybridUnit,
} from "../protocol/hybrid_shape.ts";
import { diagnostic, KernelError, own } from "../protocol/types.ts";
import type { AnalysisUnit } from "./ir.ts";
import { syntax, unwrapJsonInput } from "./json_input.ts";
import {
  compileMetricRevision,
  type MetricRevision,
  type RevisionEnvironment,
} from "./metric_revision.ts";
import { extractPolicy, policyMeet } from "./policy.ts";
import { governs } from "./source_read.ts";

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

function parseAggregateShorthand(input: unknown): AggregateShorthand {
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
  const steps: CanonicalHybridStep[] = [
    { id: "base", op: "scan", source, time },
    ...(where !== undefined
      ? [{ id: "filtered", op: "filter" as const, from: "base", where }]
      : []),
    {
      id: "result",
      op: "aggregate",
      from: where !== undefined ? "filtered" : "base",
      by: ["param(group_by)"],
      measures,
    },
  ];
  return {
    id: options.id ?? "draft_query",
    title,
    ...(options.description !== undefined && { description: options.description }),
    ...(options.domain !== undefined && { domain: options.domain }),
    ...(resolvedPrimary !== undefined && { primary_measure: resolvedPrimary }),
    version: options.version ?? "1",
    status: options.status ?? "draft",
    space: options.space ?? "personal",
    params: [{ name: "group_by", type: "dimensions", title: "分组维度", default: [] }],
    steps,
    output: "result",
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
 * compiler and governance pipeline. Rejects specialized sources before compilation without leaking
 * metadata about sources the viewer is not authorized to read.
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
  const sourceId = parsed.source;
  const inlinePolicy = extractPolicy(env.catalog);
  const effectivePolicy = env.policy ? policyMeet(inlinePolicy, env.policy) : inlinePolicy;
  const visibleSourceIds = () =>
    Object.values(env.catalog.sources)
      .filter((s) => {
        const p = own(effectivePolicy.sources, s.id);
        if (!p || !governs(s, p)) return false;
        return env.viewer.sources === "all" || own(env.viewer.sources, s.id) !== undefined;
      })
      .map((s) => s.id);

  if (env.viewer.sources !== "all" && own(env.viewer.sources, sourceId) === undefined) {
    const usable = visibleSourceIds();
    throw new KernelError([
      diagnostic(
        "ACCESS_UNAUTHORIZED",
        "base",
        `当前查看者无权访问数据源「${sourceId}」`,
        usable.length
          ? `当前已授权数据源：${usable.join("、")}；请停止该受限部分查询并提示用户核对权限`
          : "请停止该受限部分查询并提示用户核对权限",
      ),
    ]);
  }
  const source = own(env.catalog.sources, sourceId);
  const sourcePolicy = own(effectivePolicy.sources, sourceId);
  if (!source || !sourcePolicy || !governs(source, sourcePolicy)) {
    const usable = visibleSourceIds();
    throw new KernelError([
      diagnostic(
        "REFERENCE_UNKNOWN",
        "base",
        source ? `数据源「${sourceId}」在当前治理策略下不可用` : `数据源「${sourceId}」不在目录中`,
        usable.length ? `可用数据源：${usable.join("、")}` : "当前无可用数据源",
      ),
    ]);
  }
  if (
    source.privacy_tier === "strict_anonymous" ||
    source.role === "anonymous_survey" ||
    sourcePolicy.privacy_tier === "strict_anonymous"
  )
    throw new KernelError([
      diagnostic(
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
        "base",
        `数据源「${source.title}」是强匿名问卷，不能使用 aggregate 简写`,
        "请改用 inline 并通过 survey_summarize 算子读取强匿名问卷（仅允许在 safe_slice_dimensions 上切片和分组）",
      ),
    ]);
  if (source.role === "entity_survival")
    throw new KernelError([
      diagnostic(
        "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
        "base",
        `数据源「${source.title}」是全局存续流，不能使用 aggregate 简写直接聚合`,
        "请改用 inline，先 scan 已授权的明细队列，再用 attach_survival 按实体键关联全局存续流",
      ),
    ]);
  if (source.role === "org_aggregate")
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "base",
        `数据源「${source.title}」是组织级汇总表（org_aggregate），不能使用 aggregate 简写按明细表方式聚合`,
        "请改用 inline 并在 steps 中直接 scan 该源（再按业务口径做后续汇总或 derive）",
      ),
    ]);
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
      params: expanded.params,
    },
    parent !== env.parent ? { ...env, parent } : env,
  );
}
