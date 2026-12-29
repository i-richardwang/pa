import { createHash } from "node:crypto";
import {
  type AnalysisUnit,
  type BasedOnSchema,
  checkDefinition,
  compileAggregateShorthand,
  compileMetricRevision,
  type DefinedGraph,
  diagnostic,
  DomainSchema,
  IdentSchema,
  isLocalUnitId,
  isReservedMetricId,
  KernelError,
  LOCAL_UNIT_ID_PREFIX,
  logicDigest,
  parseAggregateShorthand,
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
import { type RequestContext, transitiveCallRefs } from "./request_context.ts";
import { FIRST_VERSION } from "./unit_repository.ts";
import { checkStanding, WHOLE_GRANT } from "./viewer_adapter.ts";

/** Fixed version string for run-local metric definitions. */
export const LOCAL_VERSION = "local";

/** The reserved id of a definition that has none yet: whatever it calls, it cannot be itself. */
const UNNAMED = `${LOCAL_UNIT_ID_PREFIX}00000000`;

const fromRunInput = z.strictObject({
  run_id: z.string().min(1).describe("已有查询卡片的 run_id"),
  measure: IdentSchema.optional().describe("卡片含多个局部指标时须指明要提取的指标列名"),
});

const fromViewInput = z.strictObject({
  view_id: z.string().min(1).describe("已存视图的 view_id"),
  measure: IdentSchema.optional().describe("视图含多个局部指标时须指明要提取的指标列名"),
});

const { based_on } = inlineMetricInput.shape;
const personalMetricId = IdentSchema.refine(
  (id) => !isReservedMetricId(id),
  "系统保留标识，请使用业务指标标识",
);

export const defineInput = z
  .strictObject({
    metric_id: personalMetricId
      .optional()
      .describe("要修订的已有个人指标 ID（仅用于发布新版本，不存在时直接报错；新建指标请省略）"),
    id_hint: personalMetricId
      .optional()
      .describe("新建个人指标时的可选 ID 前缀（仅新建时使用，与 metric_id 互斥）"),
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("指标中文名称；steps 方式必填，aggregate / from_run / from_view 可省略以沿用原名"),
    domain: DomainSchema.optional().describe("所属业务域（可选）"),
    primary_measure: IdentSchema.optional().describe(
      "主指标列名（steps/aggregate 多输出列时指定默认主列；from_run/from_view 不可覆写）",
    ),
    description: z.string().max(2000).optional().describe("指标业务口径说明（可选）"),
    based_on: based_on
      .unwrap()
      .nullable()
      .optional()
      .describe(
        "官方父指标 { unit_id, version? }，用于建立派生血缘；修订省略沿用原血缘，null 解除派生",
      ),
    steps: inlineMetricInput.shape.steps
      .optional()
      .describe(
        "多步自定义公式步骤列表（与 aggregate/from_run/from_view 互斥，语法见 catalog.include_guide）",
      ),
    output: IdentSchema.optional().describe(
      "最终输出步骤 ID（仅用于 steps 方式，省略默认取最后一步）",
    ),
    params: inlineMetricInput.shape.params.describe(
      "指标参数定义列表（仅用于 steps 方式，语法见 catalog.include_guide）",
    ),
    aggregate: aggregateMetricInput
      .optional()
      .describe("单源聚合简写（适合单表筛选、汇总与比率计算，与 steps/from_run/from_view 互斥）"),
    from_run: fromRunInput
      .optional()
      .describe(
        "从已有查询卡片中提取局部指标并登记为个人指标（与 steps/aggregate/from_view 互斥）",
      ),
    from_view: fromViewInput
      .optional()
      .describe("从已存视图中提取局部指标并登记为个人指标（与 steps/aggregate/from_run 互斥）"),
  })
  .superRefine((val, ctx) => {
    if (val.metric_id !== undefined && val.id_hint !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["id_hint"],
        message: "metric_id（修订已有指标）与 id_hint（新建指标前缀）互斥，不能同时指定",
      });
    }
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

type BasedOnRef = z.output<typeof BasedOnSchema>;

function resolveOfficialParent(ctx: RequestContext, ref: BasedOnRef): ReadableUnit {
  const parent = requireMetric(ctx, ref.unit_id, ref.version);
  if (parent.status !== "certified")
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "未找到可用的官方指标", "用 catalog 查看官方指标"),
    ]);
  return parent;
}

/** Single parent-lineage resolver shared by steps, inline, aggregate and extraction authoring. */
function resolveParent(
  ctx: RequestContext,
  {
    top,
    inner,
    extracted,
    prev,
  }: {
    top?: BasedOnRef | null;
    inner?: BasedOnRef;
    extracted?: AnalysisUnit;
    prev?: ReadableUnit;
  },
): ReadableUnit | undefined {
  if (top === null) return undefined;
  const outerParent = top && resolveOfficialParent(ctx, top);
  const innerParent = inner && resolveOfficialParent(ctx, inner);
  if (outerParent && innerParent) {
    if (outerParent.id !== innerParent.id || outerParent.version !== innerParent.version) {
      throw new KernelError([
        diagnostic(
          "PARAM_INVALID",
          "",
          "顶层 based_on 与 aggregate.based_on 不一致",
          "请只在一处声明 based_on，或确保两者指向同一官方指标的同一版本",
        ),
      ]);
    }
    return outerParent;
  }
  if (outerParent ?? innerParent) return outerParent ?? innerParent;
  return (
    (extracted && parentOf(ctx, extracted)) ??
    (prev?.status === "derived" ? parentOf(ctx, prev) : undefined)
  );
}

/**
 * Gates every `call` node on the pinned IR before `checkDefinition` / `linkCalls` runs, so
 * unauthorized callees fail closed with neutral diagnostics without leaking callee metadata.
 */
function admitCallRefs(ctx: RequestContext, unit: AnalysisUnit) {
  const viewer = ctx.analysisFor(WHOLE_GRANT);
  const checkedDirect = new Set<string>();
  const checkedTransitive = new Set<string>();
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
    const directKey = `${node.unit_id}@${node.version ?? ""}`;
    if (checkedDirect.has(directKey)) continue;
    checkedDirect.add(directKey);
    const callee = ctx.registry.resolve(node.unit_id, node.version);
    if (!callee) {
      const version = node.version ? ` v${node.version}` : "";
      throw new KernelError([
        diagnostic(
          "REFERENCE_UNKNOWN",
          node.id,
          `找不到被调用指标「${node.unit_id}${version}」`,
          "请用 catalog 核对可见指标与版本",
        ),
      ]);
    }
    const standing = checkStanding(
      callee,
      ctx.registry,
      ctx.pkg.catalog,
      ctx.policy,
      ctx.pkg.manifest,
      viewer,
    );
    if (!standing.ok) {
      const unauthorized = standing.diagnostics.some(
        (d) => d.code === "ACCESS_UNAUTHORIZED" || d.code === "PII_UNAUTHORIZED",
      );
      throw new KernelError([
        unauthorized
          ? diagnostic(
              "ACCESS_UNAUTHORIZED",
              node.id,
              `当前查看者无权调用指标「${node.unit_id}」`,
              "请停止该受限部分查询并提示用户核对权限",
              "stop_and_explain",
            )
          : diagnostic(
              "REFERENCE_UNKNOWN",
              node.id,
              `找不到被调用指标「${node.unit_id}」`,
              "请用 catalog 核对可见指标与版本",
            ),
      ]);
    }
    // Transitive call dependencies must also remain live (no archived or local_ targets).
    for (const dep of transitiveCallRefs(ctx.registry, callee)) {
      const key = `${dep.unit_id}@${dep.version ?? ""}`;
      if (checkedTransitive.has(key)) continue;
      checkedTransitive.add(key);
      if (isLocalUnitId(dep.unit_id))
        throw new KernelError([
          diagnostic(
            "LIFECYCLE_INVALID",
            node.id,
            `被调用指标「${node.unit_id}」依赖了临时局部指标「${dep.unit_id}」`,
            "请先登记相关指标或改用已发布的官方指标",
          ),
        ]);
      rejectArchivedMetric(ctx, dep.unit_id);
    }
  }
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
    admitCallRefs: (unit) => admitCallRefs(ctx, unit),
  };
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
  const parent = resolveParent(ctx, { top: based_on });
  const { unit } = compileFor(ctx, { ...inline, id: UNNAMED, version: LOCAL_VERSION }, { parent });
  return localUnit(unit);
}

/** Compiles a single-source aggregate shorthand into a run-local `AnalysisUnit`. */
export function compileAggregateMetric(ctx: RequestContext, aggregate: unknown): AnalysisUnit {
  const { based_on: inner, ...body } = parseAggregateShorthand(aggregate);
  const parent = resolveParent(ctx, { inner });
  const compiled = compileAggregateShorthand(
    { id: UNNAMED, version: LOCAL_VERSION, aggregate: body },
    revisionEnv(ctx, { parent }),
  );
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
  admitCallRefs(ctx, written);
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
 * Compiles a personal metric definition: `metric_id` strictly revises an existing personal metric
 * of the caller (failing loudly when absent), whereas omitting `metric_id` always creates a new
 * metric (optionally using `id_hint` as a slug prefix).
 */
export function compileMetric(
  ctx: RequestContext,
  raw: unknown,
  nextVersion: (id: string) => string | undefined,
  extracted?: AnalysisUnit,
) {
  const parsed = parseDefineInput(raw);
  const { metric_id, id_hint, based_on, steps, aggregate, from_run, from_view, ...meta } = parsed;
  if (metric_id) rejectArchivedMetric(ctx, metric_id);
  const revision = metric_id ? nextVersion(metric_id) : undefined;
  if (metric_id && !revision) {
    throw new KernelError([
      diagnostic(
        "REFERENCE_UNKNOWN",
        "metric_id",
        `个人指标「${metric_id}」不存在，无法修订`,
        "metric_id 仅用于修订已有个人指标：请先调用 catalog 核对已有个人指标 ID；若要新建指标请省略 metric_id（需要自定义 ID 前缀可改传 id_hint）",
      ),
    ]);
  }
  const existing = revision ? ctx.registry.resolve(metric_id!) : undefined;
  const prev = existing?.space === "personal" && readable(ctx, existing) ? existing : undefined;
  const id = revision ? metric_id! : UNNAMED;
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
    const parent = resolveParent(ctx, { top: based_on, extracted, prev });
    const compiled = compileExtracted(ctx, extracted, { ...meta, id, version }, { prev, parent });
    return { ...compiled, id_hint, revised: !!revision, prev, parent };
  }

  if (aggregate !== undefined) {
    const { based_on: inner, ...body } = parseAggregateShorthand(aggregate);
    const parent = resolveParent(ctx, { top: based_on, inner, prev });
    const compiled = compileAggregateShorthand(
      {
        id,
        version,
        domain: meta.domain,
        description: meta.description,
        aggregate: {
          ...body,
          ...(meta.title !== undefined && { title: meta.title }),
          ...(meta.primary_measure !== undefined && { primary_measure: meta.primary_measure }),
        },
      },
      revisionEnv(ctx, { prev, parent }),
    );
    const admitted = admitMetric(ctx, compiled.unit);
    return { ...admitted, columns: compiled.columns, id_hint, revised: !!revision, prev, parent };
  }

  const parent = resolveParent(ctx, { top: based_on, prev });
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
  return { ...compiled, id_hint, revised: !!revision, prev, parent };
}
