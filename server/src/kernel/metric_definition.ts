import { createHash } from "node:crypto";
import {
  type AnalysisUnit,
  BasedOnSchema,
  checkDefinition,
  compileAggregateShorthand,
  compileMetricRevision,
  type DefinedGraph,
  diagnostic,
  DomainSchema,
  IdentSchema,
  isLocalUnitId,
  KernelError,
  LOCAL_UNIT_ID_PREFIX,
  logicDigest,
  pinUnitCalls,
  type RevisionEnvironment,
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
import { aggregateMetricInput, inlineMetricInput } from "./inputs.ts";
import { parentOf } from "./metric_reading.ts";
import type { RequestContext } from "./request_context.ts";
import { FIRST_VERSION } from "./unit_repository.ts";
import { WHOLE_GRANT } from "./viewer_adapter.ts";

/** Fixed version string for run-local metric definitions. */
export const LOCAL_VERSION = "local";

/** The reserved id of a definition that has none yet: whatever it calls, it cannot be itself. */
const UNNAMED = `${LOCAL_UNIT_ID_PREFIX}00000000`;

const fromRunInput = z.strictObject({
  run_id: z.string().min(1),
  measure: IdentSchema.optional().describe("卡片含多个局部指标时须指明要提取的指标列名"),
});

const fromViewInput = z.strictObject({
  view_id: z.string().min(1),
  measure: IdentSchema.optional().describe("视图含多个局部指标时须指明要提取的指标列名"),
});

const { output, params, based_on, primary_measure } = inlineMetricInput.shape;

export const defineInput = z
  .strictObject({
    metric_id: IdentSchema.refine(
      (id) => !isLocalUnitId(id) && id !== "local",
      `${LOCAL_UNIT_ID_PREFIX} 前缀及 local 为系统保留的临时局部指标标识，请使用业务指标标识`,
    )
      .optional()
      .describe("已有个人指标 ID 表示修订，否则作为新 ID 前缀"),
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("指标名称；steps 方式必填，aggregate / from_run / from_view 可省略以沿用原名"),
    domain: DomainSchema.optional(),
    primary_measure,
    description: z.string().max(2000).optional(),
    based_on: based_on
      .unwrap()
      .nullable()
      .optional()
      .describe("省略时延续已有派生血缘，null 解除派生"),
    steps: inlineMetricInput.shape.steps.optional(),
    output,
    params,
    aggregate: aggregateMetricInput.optional().describe("单源聚合简写，机械展开为标准 Hybrid 定义"),
    from_run: fromRunInput.optional().describe("从已有运行卡片中显式提取局部指标并登记为个人指标"),
    from_view: fromViewInput.optional().describe("从已存视图中显式提取局部指标并登记为个人指标"),
  })
  .superRefine((val, ctx) => {
    const sources = [
      val.steps !== undefined,
      val.aggregate !== undefined,
      val.from_run !== undefined,
      val.from_view !== undefined,
    ].filter(Boolean).length;
    if (sources === 0) {
      ctx.addIssue({
        code: "custom",
        message: "请提供 steps、aggregate、from_run 或 from_view 其中一项作为指标定义来源",
      });
      return;
    }
    if (sources > 1) {
      ctx.addIssue({
        code: "custom",
        message: "steps、aggregate、from_run、from_view 互斥，每次只能指定一种定义来源",
      });
      return;
    }
    if (val.steps !== undefined && !val.title) {
      ctx.addIssue({
        code: "custom",
        path: ["title"],
        message: "使用 steps 定义指标时必须提供 title",
      });
    }
    if (val.steps === undefined && (val.output !== undefined || val.params !== undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "output 和 params 仅用于 steps 方式",
      });
    }
    if (
      (val.from_run !== undefined || val.from_view !== undefined) &&
      val.primary_measure !== undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["primary_measure"],
        message: "from_run / from_view 提取局部指标时不允许覆写 primary_measure，请保留原计算语义",
      });
    }
  });

export type DefineInput = z.output<typeof defineInput>;

export function parseDefineInput(raw: unknown): DefineInput {
  return defineInput.parse(unwrapJsonInput(raw, "input"));
}

function revisionEnv(
  ctx: RequestContext,
  lineage: { prev?: ReadableUnit; parent?: ReadableUnit },
): RevisionEnvironment {
  return {
    ...lineage,
    registry: ctx.registry,
    catalog: ctx.pkg.catalog,
    policy: ctx.policy,
    viewer: ctx.analysisFor(WHOLE_GRANT),
    manifest: ctx.pkg.manifest,
  };
}

function validateCalls(ctx: RequestContext, unit: AnalysisUnit) {
  for (const node of unit.nodes) {
    if (node.op !== "call") continue;
    if (isLocalUnitId(node.unit_id))
      throw new KernelError([
        diagnostic(
          "LIFECYCLE_INVALID",
          node.id,
          `不能在 call 中引用临时局部指标「${node.unit_id}」`,
          "请先用 define_metric 将其登记为个人指标，或把相关步骤直接并入当前公式",
        ),
      ]);
    rejectArchivedMetric(ctx, node.unit_id);
  }
}

/**
 * Compiles a submitted definition against everything its author may use in one. What it takes over
 * from an earlier version or a parent, it takes from one the author may read now.
 */
function compileFor(
  ctx: RequestContext,
  input: Parameters<typeof compileMetricRevision>[0],
  lineage: { prev?: ReadableUnit; parent?: ReadableUnit },
) {
  const compiled = compileMetricRevision(input, revisionEnv(ctx, lineage));
  validateCalls(ctx, compiled.unit);
  return { ...admitMetric(ctx, compiled.unit), columns: compiled.columns };
}

/**
 * `unit` as a run-local definition. Its id is derived from everything else the unit holds
 * (normalized to version `"local"`), so identical inline definitions share one local unit.
 */
export function localUnit({ id: _, version: _v, ...content }: AnalysisUnit): AnalysisUnit {
  const normalized = { ...content, version: LOCAL_VERSION };
  const hash = createHash("sha256").update(canonical(normalized)).digest("hex");
  return { ...normalized, id: `${LOCAL_UNIT_ID_PREFIX}${hash.slice(0, 8)}` };
}

/** Compiles an inline Hybrid DAG metric into a run-local `AnalysisUnit`. */
export function compileInlineMetric(
  ctx: RequestContext,
  { based_on, ...inline }: z.output<typeof inlineMetricInput>,
): AnalysisUnit {
  const parent = based_on && requireMetric(ctx, based_on.unit_id, based_on.version);
  const { unit } = compileFor(ctx, { ...inline, id: UNNAMED, version: LOCAL_VERSION }, { parent });
  return localUnit(unit);
}

/** Extracts an authorized `parent` from a raw aggregate shorthand's `based_on` if present. */
function aggregateParent(ctx: RequestContext, raw: unknown): ReadableUnit | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("based_on" in raw)) return;
  const based = (raw as { based_on?: unknown }).based_on;
  if (based === undefined) return;
  const parsed = BasedOnSchema.safeParse(based);
  return parsed.success ? requireMetric(ctx, parsed.data.unit_id, parsed.data.version) : undefined;
}

/** Compiles a single-source aggregate shorthand into a run-local `AnalysisUnit`. */
export function compileAggregateMetric(ctx: RequestContext, aggregate: unknown): AnalysisUnit {
  const raw = unwrapJsonInput(aggregate, "aggregate");
  const parent = aggregateParent(ctx, raw);
  const compiled = compileAggregateShorthand(
    { id: UNNAMED, version: LOCAL_VERSION, aggregate: raw },
    revisionEnv(ctx, { parent }),
  );
  validateCalls(ctx, compiled.unit);
  return localUnit(admitMetric(ctx, compiled.unit).unit);
}

/**
 * Re-validates an already-compiled local unit under live permissions as a personal metric,
 * preserving its exact IR and logic digest without lossy round-tripping.
 */
function compileExtracted(
  ctx: RequestContext,
  extracted: AnalysisUnit,
  input: {
    id: string;
    version: string;
    title?: string;
    domain?: AnalysisUnit["domain"];
    description?: string;
  },
  lineage: { prev?: ReadableUnit; parent?: ReadableUnit },
) {
  const { prev, parent } = lineage;
  if (parent && parent.status !== "certified")
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "未找到可用的官方指标", "用 catalog 查看官方指标"),
    ]);
  const { lineage: _oldLineage, assertions: _a, invariants: _i, ...base } = extracted;
  const domain = input.domain ?? base.domain ?? prev?.domain ?? parent?.domain;
  const description = input.description ?? base.description ?? prev?.description;
  const written = pinUnitCalls(
    {
      ...base,
      id: input.id,
      version: input.version,
      title: input.title ?? base.title,
      ...(domain !== undefined && { domain }),
      ...(description !== undefined && { description }),
      status: parent ? ("derived" as const) : ("draft" as const),
      space: "personal" as const,
      ...(parent && { lineage: { parent_id: parent.id, parent_version: parent.version } }),
    },
    ctx.registry,
  );
  validateCalls(ctx, written);
  const context = {
    catalog: ctx.pkg.catalog,
    policy: ctx.policy,
    viewer: ctx.analysisFor(WHOLE_GRANT),
    manifest: ctx.pkg.manifest,
    registry: ctx.registry,
    require_aggregated: true,
  };
  const result = checkDefinition({ ...context, unit: written });
  if (!result.ok) throw new KernelError(result.diagnostics);
  const checked: DefinedGraph = result.checked;
  const digest = (unit: AnalysisUnit) => logicDigest(unit, ctx.registry, ctx.pkg.catalog);
  if (parent && digest(parent) === digest(checked.unit))
    throw new KernelError([
      diagnostic(
        "LIFECYCLE_INVALID",
        "",
        "提交的计算逻辑与官方指标完全一致，无需派生",
        "请直接用 query 引用该官方指标",
      ),
    ]);
  return { ...admitMetric(ctx, checked.unit), columns: checked.output_columns };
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
  extracted?: AnalysisUnit,
) {
  const parsed = parseDefineInput(raw);
  const { metric_id, based_on, steps, aggregate, from_run, from_view, ...meta } = parsed;
  if (metric_id) rejectArchivedMetric(ctx, metric_id);
  const revision = metric_id && nextVersion(metric_id);
  const existing = revision ? ctx.registry.resolve(metric_id) : undefined;
  const prev = existing?.space === "personal" && readable(ctx, existing) ? existing : undefined;
  const id = revision ? metric_id : UNNAMED;
  const version = revision || FIRST_VERSION;

  if (from_run || from_view) {
    if (!extracted)
      throw new KernelError([
        diagnostic(
          "PARAM_INVALID",
          "",
          "缺少待提取的局部指标定义",
          "请提供有效的 run_id 或 view_id",
        ),
      ]);
    let parent: ReadableUnit | undefined;
    if (based_on) parent = requireMetric(ctx, based_on.unit_id, based_on.version);
    else if (based_on === undefined)
      parent =
        parentOf(ctx, extracted) ?? (prev?.status === "derived" ? parentOf(ctx, prev) : undefined);
    const compiled = compileExtracted(ctx, extracted, { ...meta, id, version }, { prev, parent });
    return { ...compiled, metric_id, revised: !!revision, prev, parent };
  }

  if (aggregate !== undefined) {
    const rawAgg = unwrapJsonInput(aggregate, "aggregate");
    const aggParent = aggregateParent(ctx, rawAgg);
    let parent: ReadableUnit | undefined;
    if (based_on) {
      if (
        aggParent &&
        (aggParent.id !== based_on.unit_id ||
          (based_on.version !== undefined && aggParent.version !== based_on.version))
      ) {
        throw new KernelError([
          diagnostic(
            "PARAM_INVALID",
            "",
            "顶层 based_on 与 aggregate.based_on 不一致",
            "请只在一处声明 based_on",
          ),
        ]);
      }
      parent = requireMetric(ctx, based_on.unit_id, based_on.version);
    } else if (based_on === undefined) {
      parent = aggParent ?? (prev?.status === "derived" ? parentOf(ctx, prev) : undefined);
    }
    const overridden =
      rawAgg && typeof rawAgg === "object" && !Array.isArray(rawAgg)
        ? {
            ...(rawAgg as Record<string, unknown>),
            ...(meta.title !== undefined && { title: meta.title }),
            ...(meta.primary_measure !== undefined && { primary_measure: meta.primary_measure }),
            ...(based_on === null && { based_on: undefined }),
          }
        : rawAgg;
    const compiled = compileAggregateShorthand(
      { id, version, domain: meta.domain, description: meta.description, aggregate: overridden },
      revisionEnv(ctx, { prev, parent }),
    );
    validateCalls(ctx, compiled.unit);
    const admitted = admitMetric(ctx, compiled.unit);
    return { ...admitted, columns: compiled.columns, metric_id, revised: !!revision, prev, parent };
  }

  let parent: ReadableUnit | undefined;
  if (based_on) parent = requireMetric(ctx, based_on.unit_id, based_on.version);
  else if (based_on === undefined && prev?.status === "derived") parent = parentOf(ctx, prev);
  const compiled = compileFor(
    ctx,
    {
      ...meta,
      title: meta.title!,
      steps: steps!,
      id,
      version,
    },
    { prev, parent },
  );
  return { ...compiled, metric_id, revised: !!revision, prev, parent };
}
