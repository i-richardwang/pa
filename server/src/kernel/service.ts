import { randomBytes, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  buildWorkspaceInstructions,
  checkArtifactDrift,
  ClockSpecSchema,
  compileHybridPatches,
  compileHybridUnit,
  crystallize as crystallizeUnit,
  CrystalBoxPayloadSchema,
  CSV_MIME_TYPE,
  diagnostic,
  diffUnits,
  DomainSchema,
  executeUnit,
  fork,
  formatHybridUnit,
  KernelError,
  logicDigest,
  OrgScopeSchema,
  parseUnit,
  parseClockShorthand,
  pinsForIntent,
  type RelativeClockSpec,
  pinUnitCalls,
  policyMeet,
  resolveArtifactClock,
  safeSliceDimensions,
  summarizeDiff,
  suppressionSubsumes,
  typeCheck,
  unwrapJsonInput,
  unfold,
  verifyAssertions,
  ViewSpecSchema,
  type ViewSpec,
  type ComposedView,
  type AnalysisUnit,
  type AssertionOutcome,
  type BaselineComparison,
  type CheckedGraph,
  type ClockSpec,
  type CrystalBoxPayload,
  type CsvExportResult,
  type RegressionAssertion,
  type DiffSummary,
  type ExecutionMeta,
  type GovernancePolicy,
  type KernelDiagnostic,
  type KernelRow,
  type NarrativeReport,
  type OutputColumn,
  type SavedArtifactSpec,
  type TrustBadge,
  type UnitRegistry,
  type ViewerContext,
} from "@pa/kernel";
import type {
  ArtifactView,
  OfficialViewSummary,
  CertifiedUnitView,
  DrilldownPage,
  KernelAuditOverview,
  KernelOrgDirectoryView,
  LiveGovernanceInfo,
  OrgScope,
  ResolvedPins,
  Scalar,
  ScopedOrgScope,
  WorkspaceUnit,
} from "@pa/kernel/protocol";
import { z } from "zod";
import type { GovernanceDirectory } from "../platform/governance.ts";
import { activeOrgFilters, narrowPrincipal, type Principal } from "../platform/principal.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import {
  baselineView,
  clockShorthandSchema,
  viewDerivedDiff,
  frozenClock,
  evaluateQuery,
  queryInput,
  standalone,
  type QueryResult,
} from "./query.ts";
import { compileMetric, type DefinitionResult } from "./metric_definition.ts";
import { manageBoard } from "./board_actions.ts";
import type { KernelBoardService } from "./boards.ts";
import { ANALYZE_ROW_CAP } from "./agent_format.ts";

import {
  browse,
  inspect,
  lookup,
  visibleSources,
  filterBySearch,
  type CatalogDeps,
  requireMetric,
  readable,
} from "./discovery.ts";
import { baselineDeltas, crystalCsv, csvFilename } from "./card_actions.ts";
import { loadPublication, publicationCacheKey, type KernelPackage } from "./catalog_loader.ts";
import {
  buildLogicPin,
  executionDigest,
  prepareView,
  viewDrift,
  viewSummary,
  visibleView,
} from "./views.ts";
import { canDrilldown, inspectRecordsInput, inspectRunRecords } from "./drilldown.ts";
import { describeKernelError, kernelErrors } from "./errors.ts";
import {
  KernelStore,
  type KernelArtifactRecord,
  type KernelRunRecord,
  type KernelAuditEntry,
  type QuarantinedUnit,
  type RunGovernanceSnapshot,
  type RunMode,
} from "./store.ts";
import {
  policyForViewer,
  policySensitivities,
  principalToViewer,
  unitVisibleToViewer,
  viewerSubsumes,
} from "./viewer_adapter.ts";

export { frozenClock, ANALYZE_ROW_CAP };

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RUN_TTL_MS = DAY_MS;

const ident = z.string().regex(/^[a-z][a-z0-9_]*$/, "必须为小写 ASCII snake_case 标识符");
const jsonish = z.union([z.record(z.string(), z.unknown()), z.string()]);
export const clockInput = z
  .union([ClockSpecSchema, z.record(z.string(), z.unknown()), z.string()])
  .describe(
    '推荐传 JSON 对象：{"kind":"point","at":"2026-11"}、{"kind":"latest"}、{"kind":"series","points":[...]} 或 {"kind":"range","from":"2026-01","to":"2026-11","grain":"month"}（按周 range 使用 YYYY-MM-DD 与 grain:"week"）',
  );
const paramsInput = jsonish.describe("参数取值对象，键为参数名").optional();

const viewFields = ViewSpecSchema.shape;
export const viewSliceArgs = {
  group_by: z
    .union([viewFields.group_by.unwrap(), z.string()])
    .optional()
    .describe("统一分组维度，空数组表示整体"),
  filters: z
    .union([viewFields.filters.unwrap(), z.string()])
    .optional()
    .describe("视图切片，eq/neq 用 value，in 用 values"),
};
export const viewArgs = {
  ...viewSliceArgs,
  view_id: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("official_views 的 ID 或可见的视图制品 ID，与 metrics 二选一"),
  metrics: z
    .union([viewFields.metrics, z.string()])
    .optional()
    .describe("即时组合的指标引用，重名度量用 as 区分"),
  description: viewFields.description,
  domain: viewFields.domain,
  presentation: viewFields.presentation,
};
export const analyzeInput = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("view"),
    ...viewArgs,
    clock: clockInput.optional(),
    title: z.string().min(1).max(200).optional(),
    params: paramsInput,
  }),
  z.strictObject({
    mode: z.literal("certified"),
    unit_id: ident,
    version: z.string().min(1).optional(),
    clock: clockInput,
    params: paramsInput,
  }),
  z.strictObject({
    mode: z.literal("fork"),
    parent_id: ident,
    parent_version: z.string().min(1).optional(),
    patches: z
      .union([z.array(z.record(z.string(), z.unknown())), z.string()])
      .describe("Strict-Op Hybrid 补丁数组"),
    clock: clockInput,
    params: paramsInput,
    title: z.string().min(1).max(200).optional(),
  }),
  z.strictObject({
    mode: z.literal("compose"),
    query: jsonish.describe("Strict-Op Hybrid 分析单元 { title, steps, output? }"),
    clock: clockInput,
    params: paramsInput,
    title: z.string().min(1).max(200).optional(),
  }),
]);

export const assertionInput = z.strictObject({
  id: ident,
  description: z.string().min(1),
  clock: clockShorthandSchema,
  params: z.record(z.string(), z.unknown()).optional(),
  row_where: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
  column: z.string().min(1),
  expect: z.number(),
  tolerance: z.number().min(0).optional(),
});

export const liftParamInput = z.strictObject({
  name: ident,
  type: z.enum([
    "string",
    "number",
    "boolean",
    "date",
    "month",
    "year",
    "string_list",
    "number_list",
  ]),
  title: z.string().min(1),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  node_ids: z.array(z.string()).optional(),
});

const crystallizeFields = z.strictObject({
  run_id: z.string().min(1).optional(),
  query: jsonish.optional(),
  id: ident,
  primary_measure: ident.optional(),
  title: z.string().min(1).max(200),
  domain: DomainSchema.optional(),
  description: z.string().max(2000).optional(),
  version: z.string().min(1).max(40),
  lift_params: z.array(liftParamInput).default([]),
  assertions: z.array(assertionInput).min(1, "认证须至少附带一条回归断言"),
  validation_clock: clockShorthandSchema,
  sample_params: z.record(z.string(), z.unknown()).optional(),
});
export const crystallizeInput = crystallizeFields.refine(
  (v) => (v.run_id === undefined) !== (v.query === undefined),
  "run_id 与 query 须且只能提供一个",
);

export const certifyInput = crystallizeFields.omit({ query: true, run_id: true }).extend({
  metric_id: ident,
  version_to_certify: z.string().optional(),
  validation_clock: clockShorthandSchema.optional(),
});

export const relativeClock = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("latest") }),
  z.strictObject({
    kind: z.literal("trailing"),
    count: z.number().int().min(1).max(60),
    unit: z.enum(["month", "year"]),
  }),
]);
export const relativeClockInput = z
  .union([relativeClock, z.string()])
  .describe(
    'clock_mode="relative" 时必填，推荐传 JSON 对象：{"kind":"latest"} 或 {"kind":"trailing","count":12,"unit":"month"}',
  );
const artifactId = z.string().min(1).max(200);

export const saveArtifactInput = z.strictObject({
  run_id: z.string().min(1),
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  visibility: z.enum(["private", "shared"]).default("private"),
  logic_mode: z.enum(["pinned", "follow"]).default("pinned"),
  vintage_mode: z.enum(["pinned", "latest"]).default("pinned"),
  clock_mode: z.enum(["fixed", "relative"]).default("fixed"),
  relative_clock: relativeClockInput.optional(),
});

export const saveViewInput = z.strictObject({
  action: z.enum(["save", "archive"]).optional(),
  view_id: artifactId.optional(),
  intent: z.enum(["live", "snapshot"]).optional(),
  run_id: artifactId.optional(),
  title: saveArtifactInput.shape.title,
  description: saveArtifactInput.shape.description,
  visibility: saveArtifactInput.shape.visibility,
  trailing_window: z.enum(["latest", "last_6_months", "last_12_months"]).optional(),
  advanced_pins: z
    .strictObject({
      logic_mode: saveArtifactInput.shape.logic_mode.removeDefault().optional(),
      vintage_mode: saveArtifactInput.shape.vintage_mode.removeDefault().optional(),
      clock_mode: saveArtifactInput.shape.clock_mode.removeDefault().optional(),
      relative_clock: relativeClockInput.optional(),
    })
    .optional(),
});
export const manageArtifactsInput = z.discriminatedUnion("action", [
  saveArtifactInput.extend({ action: z.literal("save") }),
  z.strictObject({ action: z.literal("list"), search: z.string().max(200).optional() }),
  z.strictObject({ action: z.literal("get"), artifact_id: artifactId }),
  z.strictObject({ action: z.literal("check_drift"), artifact_id: artifactId }),
  z.strictObject({
    action: z.literal("run"),
    artifact_id: artifactId,
    pin_mode: z.enum(["pinned", "latest"]).default("pinned"),
    logic_override: z.enum(["pinned", "latest"]).optional(),
    vintage_override: z.enum(["pinned", "latest"]).optional(),
    clock_override: z.enum(["fixed", "relative"]).optional(),
  }),
  z.strictObject({ action: z.literal("archive"), artifact_id: artifactId }),
]);

/** Artifact replay: pins resolve per saved mode unless overridden; `clock` is a one-off trial clock. */
export const artifactRunInput = z.strictObject({
  artifact_id: artifactId,
  pin_mode: z.enum(["pinned", "latest"]).default("pinned"),
  logic_override: z.enum(["pinned", "latest"]).optional(),
  vintage_override: z.enum(["pinned", "latest"]).optional(),
  clock_override: z.enum(["fixed", "relative"]).optional(),
  clock: clockInput.optional(),
});

export const auditOverviewInput = z.strictObject({
  days: z.coerce.number<number>().int().min(1).max(90).default(30),
  user_id: z.string().min(1).max(300).optional(),
  action: z.string().min(1).max(100).optional(),
  outcome: z.enum(["ok", "error"]).optional(),
  limit: z.coerce.number<number>().int().min(1).max(200).default(50),
  offset: z.coerce.number<number>().int().min(0).default(0),
});

export const discoverInput = z.strictObject({
  search: z.string().max(200).optional(),
  include_instructions: z.boolean().default(true),
});

const runIdInput = z.strictObject({ run_id: z.string().min(1) });
export const rerunCardInput = z.strictObject({
  ...viewSliceArgs,
  run_id: z.string().min(1),
  clock: clockInput.optional(),
  params: paramsInput,
});
export const dimensionValuesInput = z.strictObject({
  source_ids: z.array(ident).min(1).max(20),
  column: ident,
  org_override: OrgScopeSchema.optional(),
});

export type AnalyzeSuccess = {
  ok: true;
  run_id: string;
  trust_badge: TrustBadge;
  unit_id: string;
  unit_version: string;
  title: string;
  publication_version: string;
  effective_watermarks: Record<string, string>;
  columns: OutputColumn[];
  rows: KernelRow[];
  total_rows: number;
  truncated: boolean;
  meta: ExecutionMeta;
  narrative: NarrativeReport;
  diff?: DiffSummary;
  can_drilldown: boolean;
  empty_result_note?: string;
};
export type AnalyzeResult = AnalyzeSuccess | { ok: false; diagnostics: KernelDiagnostic[] };
/** Full gated card of a fresh run, for app-only fast paths that never reach a model. */
export type CardResult =
  | { ok: true; payload: CrystalBoxPayload }
  | { ok: false; diagnostics: KernelDiagnostic[] };

export type CrystallizeResult =
  | {
      ok: true;
      unit_id: string;
      version: string;
      title: string;
      params: AnalysisUnit["params"];
      assertion_outcomes: AssertionOutcome[];
    }
  | { ok: false; diagnostics: KernelDiagnostic[]; assertion_outcomes?: AssertionOutcome[] };

export interface KernelServiceOptions {
  db: SqliteDatabase;
  packageDir: string;
  dataDir: string;
  /** Overrides the department path index the `current` publication's org directory derives. */
  deptPathIndex?: ReadonlyMap<string, string[]>;
  /** DuckDB `memory_limit`, such as `1GB`. */
  memoryLimit?: string;
  threads?: number;
  runTtlMs?: number;
  now?: () => Date;
}

/** A replayed artifact as a full gated card; pins are reported whether or not it ran. */
export type ArtifactRunResult = CardResult & { resolved_pins: ResolvedPins };

/** A viewer holding no org restriction, sensitivity grant or real-name access. */
const PUBLIC_VIEWER: ViewerContext = {
  viewer_id: "public",
  authorized_orgs: ["*"],
  capabilities: { pii_drilldown: false, sensitivities: [] },
};
/** Reads certified units only: a viewer role owns no personal units and reads no project ones. */
const PUBLIC_PRINCIPAL: Principal = {
  userId: "",
  email: "",
  name: "",
  role: "viewer",
  orgScope: { kind: "all" },
  sensitiveScopes: [],
};

const withoutDrilldown = (viewer: ViewerContext): ViewerContext => ({
  ...viewer,
  capabilities: { ...viewer.capabilities, pii_drilldown: false },
});

const viewerContextSchema: z.ZodType<ViewerContext> = z.strictObject({
  viewer_id: z.string(),
  authorized_orgs: z.array(z.string()),
  authorized_dept_paths: z.array(z.string()).optional(),
  capabilities: z.strictObject({
    pii_drilldown: z.boolean(),
    sensitivities: z.array(z.string()),
  }),
});

function savedOrgFilters(governance?: RunGovernanceSnapshot): ScopedOrgScope[] {
  return [
    ...(governance?.org_filter ? [governance.org_filter] : []),
    ...(governance?.org_filters ?? []),
  ];
}

/** Historical package units supplemented with non-conflicting newer versions from `current`. */
function mergedUnits(
  historical: readonly AnalysisUnit[],
  current: readonly AnalysisUnit[],
): AnalysisUnit[] {
  const seen = new Set(historical.map((u) => `${u.id}@${u.version}`));
  return [...historical, ...current.filter((u) => !seen.has(`${u.id}@${u.version}`))];
}

/** Historical publications kept loaded for pinned artifact replays. */
const VINTAGE_CACHE_SIZE = 8;
const VINTAGE_RE = /^[A-Za-z0-9._-]+$/;

export interface RequestContext {
  artifactId?: string;
  pkg: KernelPackage;
  /** Governance `pkg.catalog` is read under: see `effectivePolicy`. */
  policy: GovernancePolicy;
  /** `pkg` is a pinned historical publication rather than `current`. */
  historical?: boolean;
  /** Drilldown-capable viewer derived from the principal. */
  viewer: ViewerContext;
  /** Viewer used for analysis; real-name columns never enter aggregate results or `kernel_run`. */
  analysis: ViewerContext;
  registry: UnitRegistry;
  quarantined: QuarantinedUnit[];
}

/**
 * Governance a publication is read under: its own, or for a historical publication the meet with
 * `current`'s, so a replay obeys both and never resurrects revoked access.
 */
const effectivePolicy = (pkg: KernelPackage, current: KernelPackage): GovernancePolicy =>
  pkg === current ? pkg.policy : policyMeet(pkg.policy, current.policy);

function findQuarantined(
  list: readonly QuarantinedUnit[],
  id: string,
  version?: string,
): QuarantinedUnit | undefined {
  const hits = list.filter((q) => q.id === id && (!version || q.version === version));
  return hits.at(-1);
}

const MODE_BY_STATUS: Record<AnalysisUnit["status"], RunMode> = {
  certified: "certified",
  derived: "fork",
  draft: "compose",
};
const BADGE_BY_STATUS: Record<AnalysisUnit["status"], TrustBadge> = {
  certified: "certified",
  derived: "derived",
  draft: "draft",
};

function clockFrom(raw: unknown): ClockSpec {
  const parsed = parseClockShorthand(
    typeof raw === "string" && /^\s*[[{"]/.test(raw) ? unwrapJsonInput(raw, "clock") : raw,
  );
  if (parsed.kind === "trailing")
    throw new KernelError([
      diagnostic(
        "CLOCK_INVALID",
        "",
        "此处不支持相对尾随时钟",
        "请使用 latest、固定时点、时点数组或明确的时间范围",
      ),
    ]);
  return parsed.clock;
}

function relativeClockFrom(raw: unknown): z.infer<typeof relativeClock> | undefined {
  if (raw === undefined) return undefined;
  const unwrapped = unwrapJsonInput(raw, "relative_clock");
  const parsed = relativeClock.safeParse(unwrapped);
  if (!parsed.success)
    throw kernelErrors.validation(
      'relative_clock 不合法，请传 {"kind":"latest"} 或 {"kind":"trailing","count":12,"unit":"month"}',
    );
  return parsed.data;
}

/** Multi-keyword token search: prefers AND matches and falls back to OR when AND is empty. */
function paramsFrom(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  const value = unwrapJsonInput(raw, "params");
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "",
        "params 必须是以参数名为键的对象",
        '写作 {"promo_year": 2025}',
      ),
    ]);
  return value as Record<string, unknown>;
}

function editView(
  view: ViewSpec,
  input: { group_by?: unknown; filters?: unknown },
  edits: Record<string, unknown>,
): ViewSpec {
  const { group_by, ...params } = edits;
  const group = input.group_by ?? group_by;
  const metrics = view.metrics.map((m) => ({ ...m }));
  for (const [key, value] of Object.entries(params)) {
    // Composed cards expose scalar inputs under the composer's m_<index>_ prefix.
    const qualified = /^m_([0-9]+)_(.+)$/.exec(key);
    const ref = qualified
      ? metrics[Number(qualified[1])]
      : metrics.length === 1
        ? metrics[0]
        : undefined;
    if (!ref)
      throw new KernelError([
        diagnostic(
          "PARAM_INVALID",
          "",
          `无法确定参数所属指标：${key}`,
          "请在 metrics 各项中指定 params",
        ),
      ]);
    ref.params = { ...ref.params, [qualified?.[2] ?? key]: value };
  }
  return {
    ...view,
    metrics,
    ...(group !== undefined && {
      group_by: viewFields.group_by.parse(unwrapJsonInput(group, "group_by")),
    }),
    ...(input.filters !== undefined && {
      filters: viewFields.filters.parse(unwrapJsonInput(input.filters, "filters")),
    }),
  };
}

function outputSensitivity(checked: CheckedGraph): string[] {
  const rel = checked.output.type;
  return [
    ...new Set([...rel.sensitivity, ...Object.values(rel.columns).flatMap((c) => c.sensitivity)]),
  ].sort();
}

function driftSpec(a: KernelArtifactRecord): SavedArtifactSpec {
  const logic = a.logic_pin;
  return {
    id: a.id,
    title: a.title,
    logic_pin:
      logic.mode === "follow"
        ? { mode: "follow", unit_id: logic.unit_id }
        : {
            mode: "pinned",
            unit_id: logic.unit_id,
            version: logic.unit_version,
            logic_digest: logic.logic_digest,
          },
    vintage_pin:
      a.vintage_pin.mode === "latest"
        ? { mode: "latest" }
        : { mode: "pinned", vintage: a.vintage_pin.publication_version },
    clock_pin:
      a.clock_pin.mode === "relative" && a.clock_pin.relative
        ? { mode: "relative", spec: a.clock_pin.relative }
        : { mode: "fixed", spec: frozenClock(a.clock_pin.clock_spec, a.clock_pin.resolved_points) },
    params: logic.params,
  };
}

type Audited<T> = { value: T; audit?: Partial<Omit<KernelAuditEntry, "user_id">> };

/** A diagnostics-only rejection: returned to the caller for self-healing and audited as an error. */
function rejected(
  diagnostics: KernelDiagnostic[],
  audit?: Partial<KernelAuditEntry>,
): Audited<{ ok: false; diagnostics: KernelDiagnostic[] }> {
  return {
    value: { ok: false, diagnostics },
    audit: { ...audit, outcome: "error", error_code: diagnostics[0]?.code ?? "KERNEL_DIAGNOSTICS" },
  };
}

function personalId(base: string): string {
  return `${base.slice(0, 40)}_${randomBytes(4).toString("hex")}`;
}

/** Best-effort run id for auditing a request before its input is validated. */
function runIdOf(raw: unknown): string | undefined {
  return typeof raw === "object" && raw !== null && "run_id" in raw
    ? String((raw as { run_id: unknown }).run_id)
    : undefined;
}

/** The model-facing view of a card: rows capped inline, the full gated result stays in `kernel_run`. */
function analyzeSuccess(payload: CrystalBoxPayload): AnalyzeSuccess {
  return {
    ok: true,
    run_id: payload.run_id,
    trust_badge: payload.trust_badge,
    unit_id: payload.unit_id,
    unit_version: payload.unit_version,
    title: payload.title,
    publication_version: payload.publication_version,
    effective_watermarks: payload.effective_watermarks,
    columns: payload.columns,
    rows: payload.rows.slice(0, ANALYZE_ROW_CAP),
    total_rows: payload.rows.length,
    truncated: payload.rows.length > ANALYZE_ROW_CAP,
    meta: payload.meta,
    narrative: payload.narrative,
    ...(payload.diff && { diff: payload.diff }),
    can_drilldown: payload.can_drilldown,
    ...(payload.rows.length === 0 && {
      empty_result_note:
        "本次查询返回 0 行结果。若与预期不符，请先核对筛选条件是否写错了维度列（例如一级组织与二级部门混淆）或枚举值后再决定是否修正重查；若因查看者组织范围权限裁剪导致无行，切勿将空结果误报为 0 人。",
    }),
  };
}

const workspaceUnit = (u: AnalysisUnit): WorkspaceUnit => ({
  id: u.id,
  version: u.version,
  title: u.title,
  ...(u.domain && { domain: u.domain }),
  ...(u.primary_measure && { primary_measure: u.primary_measure }),
  ...(u.description && { description: u.description }),
  params: u.params,
  output: u.output,
  node_ids: u.nodes.map((n) => ({ id: n.id, op: n.op, ...(n.label && { label: n.label }) })),
});

/** PA Next kernel service: governed discovery, analysis, drilldown, promotion and artifacts. */
export class KernelService {
  readonly store: KernelStore;
  private readonly options: KernelServiceOptions;
  private readonly instance: DuckDBInstance;
  private readonly now: () => Date;
  private loaded?: { key: string; pkg: Promise<KernelPackage> };
  /** Last `current` package that finished loading; serves synchronous governance reads. */
  private current?: KernelPackage;
  private publicMembers?: { pkg: KernelPackage; certified: number; ids: ReadonlySet<string> };
  private readonly vintages = new Map<string, { key: string; pkg: Promise<KernelPackage> }>();

  private constructor(options: KernelServiceOptions, instance: DuckDBInstance) {
    this.options = options;
    this.instance = instance;
    this.now = options.now ?? (() => new Date());
    this.store = new KernelStore(options.db, this.now);
  }

  static async open(options: KernelServiceOptions): Promise<KernelService> {
    const instance = await DuckDBInstance.create(":memory:", {
      threads: String(options.threads ?? 2),
      ...(options.memoryLimit && { memory_limit: options.memoryLimit }),
    });
    const service = new KernelService(options, instance);
    try {
      await service.snapshot();
      return service;
    } catch (error) {
      instance.closeSync();
      throw error;
    }
  }

  close(): void {
    this.instance.closeSync();
  }

  /** Resolves `current` and loads its publication; rejects when analyses cannot be served. */
  async ready(): Promise<void> {
    await this.snapshot();
  }

  /**
   * Package bound to the publication `current` resolves to now; reloads after an atomic switch.
   * The link is resolved once and the package loads from that exact directory.
   */
  private async snapshot(): Promise<KernelPackage> {
    const dir = await resolveInside(this.options.dataDir, "current");
    const key = await publicationCacheKey(this.options.packageDir, dir);
    if (this.loaded?.key !== key) {
      this.vintages.clear();
      const pkg = loadPublication(this.instance, this.options.packageDir, dir);
      this.loaded = { key, pkg };
      pkg.catch(() => {
        if (this.loaded?.pkg === pkg) this.loaded = undefined;
      });
    }
    const pending = this.loaded.pkg;
    const pkg = await pending;
    if (this.loaded?.pkg === pending) this.current = pkg;
    return pkg;
  }

  /** Department id to path index that org grants resolve through. */
  private deptPaths(current: KernelPackage): ReadonlyMap<string, string[]> {
    return this.options.deptPathIndex ?? current.orgDirectory.deptPathIndex;
  }

  /**
   * Package bound to the immutable `versions/<vintage>` publication, for pinned replays. The
   * directory is re-resolved on every call so a pruned vintage fails even when it is cached.
   */
  private async snapshotForVintage(vintage: string): Promise<KernelPackage> {
    const current = await this.snapshot();
    if (vintage === current.manifest.vintage) return current;
    if (!VINTAGE_RE.test(vintage) || /^\.+$/.test(vintage))
      throw kernelErrors.validation(`数据版本「${vintage}」不合法`);
    const subpath = `versions/${vintage}`;
    let dir: string;
    try {
      dir = await resolveInside(this.options.dataDir, subpath);
    } catch (error) {
      this.vintages.delete(vintage);
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw kernelErrors.conflict(
          `制品锁定的历史数据版本 ${vintage} 已清理，请将 vintage_override 设为 latest 以当前版本重跑`,
        );
      throw error;
    }
    const key = await publicationCacheKey(this.options.packageDir, dir);
    let entry = this.vintages.get(vintage);
    if (entry?.key !== key) {
      const pkg = loadPublication(this.instance, this.options.packageDir, dir);
      entry = { key, pkg };
      pkg.catch(() => {
        if (this.vintages.get(vintage)?.pkg === pkg) this.vintages.delete(vintage);
      });
    }
    this.vintages.delete(vintage);
    this.vintages.set(vintage, entry);
    while (this.vintages.size > VINTAGE_CACHE_SIZE)
      this.vintages.delete(this.vintages.keys().next().value!);
    const pkg = await entry.pkg;
    if (pkg.manifest.vintage !== vintage)
      throw kernelErrors.conflict(
        `数据版本目录 ${vintage} 的发布清单声明为 ${pkg.manifest.vintage}，拒绝重放`,
      );
    return pkg;
  }

  private async context(principal: Principal): Promise<RequestContext> {
    const pkg = await this.snapshot();
    const viewer = principalToViewer(
      principal,
      pkg.policy,
      this.deptPaths(pkg),
      pkg.orgDirectory.orgsByDeptPath,
    );
    const { registry, quarantined } = this.store.loadResolver(principal, pkg.units);
    return {
      pkg,
      policy: pkg.policy,
      viewer,
      analysis: withoutDrilldown(viewer),
      registry,
      quarantined,
    };
  }

  /** Live viewer snapshot resolved for `principal`, recorded on agent session creation. */
  async viewerSnapshot(principal: Principal): Promise<ViewerContext> {
    return (await this.context(principal)).viewer;
  }

  /**
   * True iff `recorded` is a valid `ViewerContext` for `principal` covered by `principal`'s live
   * permissions; missing, malformed or narrowed scopes fail closed.
   */
  async viewerCovers(principal: Principal, recorded: unknown): Promise<boolean> {
    if (recorded === null || recorded === undefined) return false;
    let raw: unknown = recorded;
    if (typeof recorded === "string") {
      try {
        raw = JSON.parse(recorded);
      } catch {
        return false;
      }
    }
    const parsed = viewerContextSchema.safeParse(raw);
    if (!parsed.success) return false;
    const ctx = await this.context(principal);
    return (
      parsed.data.viewer_id === ctx.viewer.viewer_id &&
      viewerSubsumes(ctx.viewer, parsed.data, ctx.pkg.orgDirectory.orgsByDeptPath)
    );
  }

  private clonePersonalUnit(ownerId: string, unit: AnalysisUnit, version = "1"): AnalysisUnit {
    const copy: AnalysisUnit = {
      ...unit,
      id: personalId(unit.id),
      version,
      space: "personal",
    };
    this.store.registerUnit(ownerId, copy, this.livePackage().units);
    return copy;
  }

  /** A copied view must remain runnable without access to the original owner's personal space. */
  copyRunLogic(
    principal: Principal,
    run: KernelRunRecord,
    visibility: KernelArtifactRecord["visibility"],
  ) {
    if (!run.view_spec)
      return {
        unit:
          run.unit.status === "certified"
            ? run.unit
            : this.clonePersonalUnit(principal.userId, run.unit),
        view_spec: undefined,
      };
    const view: ViewSpec = {
      ...run.view_spec,
      space: visibility === "shared" ? "shared" : "personal",
    };
    const sourceId = run.governance?.artifact_id;
    if (!sourceId) return { unit: run.unit, view_spec: view };
    const source = this.store.getArtifact(principal, sourceId);
    const registry = this.store.resolverForArtifact(principal, source, this.livePackage().units);
    const copies = new Map<AnalysisUnit, AnalysisUnit>();
    let root = run.unit;
    view.metrics = view.metrics.map((ref) => {
      const metric = registry.resolve(ref.unit_id, ref.version);
      if (!metric) throw kernelErrors.notFound("无法复制制品所引用的指标");
      if (metric.status === "certified") return ref;
      const copy =
        copies.get(metric) ?? this.clonePersonalUnit(principal.userId, metric, metric.version);
      copies.set(metric, copy);
      if (view.metrics.length === 1 && !view.filters?.length && !ref.as) root = copy;
      return { ...ref, unit_id: copy.id, version: copy.version };
    });
    return { unit: root, view_spec: view };
  }

  /** Builds a canonical LogicPin with first-class per-metric pins for View runs. */
  logicPinForRun(
    principal: Principal,
    mode: "pinned" | "follow",
    unit: AnalysisUnit,
    params: Record<string, unknown>,
    logicDigestValue: string,
    view?: ViewSpec,
    artifact?: Pick<
      KernelArtifactRecord,
      "id" | "owner_id" | "visibility" | "logic_pin" | "view_spec"
    >,
  ) {
    const units = this.livePackage().units;
    const registry = artifact
      ? this.store.resolverForArtifact(principal, artifact as KernelArtifactRecord, units)
      : this.store.resolverFor(principal, units);
    return buildLogicPin(mode, unit, params, logicDigestValue, registry, view);
  }

  private async audited<T>(
    principal: Principal,
    entry: Omit<KernelAuditEntry, "user_id" | "outcome">,
    run: () => Promise<Audited<T>>,
  ): Promise<T> {
    const start = performance.now();
    try {
      const { value, audit } = await run();
      this.store.audit({
        user_id: principal.userId,
        outcome: "ok",
        ...entry,
        ...audit,
        duration_ms: performance.now() - start,
      });
      return value;
    } catch (error) {
      this.store.audit({
        user_id: principal.userId,
        ...entry,
        outcome: "error",
        error_code: describeKernelError(error).code,
        duration_ms: performance.now() - start,
      });
      throw error;
    }
  }

  async browseCatalog(principal: Principal, input: unknown = {}, deps: CatalogDeps = {}) {
    const ctx = await this.context(principal);
    return browse(
      principal,
      ctx,
      this.workspace(principal, ctx, { include_instructions: false }),
      input,
      deps,
    );
  }

  async inspectCatalog(principal: Principal, input: unknown, deps: CatalogDeps = {}) {
    return inspect(this, principal, await this.context(principal), input, deps);
  }

  async lookupEntities(principal: Principal, input: unknown) {
    return lookup(this, principal, await this.context(principal), input);
  }

  async discoverWorkspace(principal: Principal, rawOptions: unknown = {}) {
    const options = discoverInput.parse(rawOptions ?? {});
    return this.workspace(principal, await this.context(principal), options);
  }

  private workspace(
    principal: Principal,
    ctx: RequestContext,
    options: z.infer<typeof discoverInput>,
  ) {
    const { catalog, manifest } = ctx.pkg;
    const visible = policyForViewer(catalog, ctx.policy, ctx.analysis);
    const visibleWatermarks = Object.fromEntries(
      Object.entries(manifest.watermarks).filter(([id]) => Object.hasOwn(visible.sources, id)),
    );
    const allSources = visibleSources(ctx);
    const sources = filterBySearch(allSources, options.search, (s) => [
      s.id,
      s.title,
      ...s.columns.flatMap((c) => [c.name, c.title]),
    ]);
    const visibleCertified = ctx.registry
      .listCertified()
      .filter((u) =>
        unitVisibleToViewer(u, ctx.registry, catalog, ctx.policy, manifest, ctx.analysis),
      );
    const certified = filterBySearch(visibleCertified, options.search, (u) => [
      u.id,
      u.title,
      u.description,
      u.domain,
      u.primary_measure,
    ]);
    const artifacts = filterBySearch(
      this.store
        .listArtifacts(principal)
        .flatMap((a) => this.readableArtifact(principal, a, ctx) ?? []),
      options.search,
      (a) => [a.id, a.title, a.description],
    );
    return {
      publication_version: manifest.vintage,
      published_at: manifest.published_at,
      watermarks: visibleWatermarks,
      viewer: {
        org_scope: ctx.viewer.authorized_orgs.includes("*")
          ? ("all" as const)
          : {
              organizations: ctx.viewer.authorized_orgs,
              dept_paths: ctx.viewer.authorized_dept_paths ?? [],
            },
        sensitivities: ctx.viewer.capabilities.sensitivities,
        pii_drilldown: ctx.viewer.capabilities.pii_drilldown,
        visibility_note:
          "以下仅列出当前账号可见的组织范围、数据源与认证口径。若用户询问的业务域未在列表中出现，可能是尚未接入，也可能受当前账号敏感域授权限制；请中性提示用户核对权限或数据接入情况，不要断定公司未上传该数据，也不要建议用户手工上传。",
      },
      sources,
      certified_units: certified.map(workspaceUnit),
      official_views: filterBySearch(this.officialViews(ctx), options.search, (v) => [
        v.id,
        v.title,
        v.description,
        v.domain,
        ...v.metrics.map((m) => m.unit_id),
      ]),
      artifacts,
      ...(principal.role === "admin" &&
        ctx.quarantined.length > 0 && {
          quarantined_units: ctx.quarantined.map((q) => ({
            id: q.id,
            version: q.version,
            title: q.title,
            reason: q.diagnostics.map((d) => d.message).join("；"),
          })),
        }),
      ...(options.include_instructions && {
        instructions: buildWorkspaceInstructions({
          catalog,
          policy: visible,
          certified_units: certified,
          viewer: ctx.analysis,
          watermarks: visibleWatermarks,
        }),
      }),
    };
  }

  /** Certified units the caller can see, with their sources, callees and regression coverage. */
  async listCertifiedUnits(principal: Principal): Promise<CertifiedUnitView[]> {
    const ctx = await this.context(principal);
    const { catalog, manifest } = ctx.pkg;
    return ctx.registry
      .listCertified()
      .filter((u) =>
        unitVisibleToViewer(u, ctx.registry, catalog, ctx.policy, manifest, ctx.analysis),
      )
      .map((u) => ({
        ...workspaceUnit(u),
        sources: [...new Set(u.nodes.flatMap((n) => ("source" in n ? [n.source] : [])))],
        calls: u.nodes.flatMap((n) =>
          n.op === "call" ? [{ unit_id: n.unit_id, ...(n.version && { version: n.version }) }] : [],
        ),
        assertion_count: u.assertions?.length ?? 0,
      }));
  }

  private officialViews(ctx: RequestContext): OfficialViewSummary[] {
    return ctx.pkg.views.filter((view) => visibleView(ctx, view)).map(viewSummary);
  }

  async listOfficialViews(principal: Principal): Promise<OfficialViewSummary[]> {
    return this.officialViews(await this.context(principal));
  }

  private analyzeView(
    principal: Principal,
    ctx: RequestContext,
    input: Extract<z.infer<typeof analyzeInput>, { mode: "view" }>,
  ) {
    if (!!input.view_id === (input.metrics !== undefined))
      throw new KernelError([
        diagnostic("PARAM_INVALID", "", "视图须指定 view_id 或 metrics", "两者只填一个"),
      ]);
    let view: ViewSpec;
    let latest = false;
    if (input.view_id) {
      const preset = ctx.pkg.views.find((v) => v.id === input.view_id);
      const saved = !preset ? this.store.findArtifact(principal, input.view_id) : undefined;
      if (preset && visibleView(ctx, preset)) view = { ...viewSummary(preset), space: "official" };
      else if (saved?.view_spec && !saved.archived_at) {
        view = { ...saved.view_spec, title: saved.title };
        ctx.registry = this.store.resolverForArtifact(principal, saved, ctx.pkg.units);
        if (!visibleView(ctx, view))
          throw new KernelError([
            diagnostic("REFERENCE_UNKNOWN", "", "视图不存在或无权访问", "请从当前工作区选择视图"),
          ]);
        if (saved.owner_id !== principal.userId && saved.logic_pin.unit_status !== "certified")
          ctx.artifactId = saved.id;
        latest = saved.logic_pin.mode === "follow";
      } else
        throw new KernelError([
          diagnostic("REFERENCE_UNKNOWN", "", "视图不存在或无权访问", "请从当前工作区选择视图"),
        ]);
    } else {
      const metrics = viewFields.metrics.parse(unwrapJsonInput(input.metrics, "metrics"));
      view = {
        id: personalId("view"),
        space: "personal",
        metrics,
        title: metrics
          .map((m) => ctx.registry.resolve(m.unit_id, m.version)?.title ?? m.unit_id)
          .join("、"),
        description: input.description,
        domain: input.domain,
        presentation: input.presentation,
      };
    }
    const clock =
      input.clock === undefined
        ? (view.clock ?? { kind: "latest" as const })
        : clockFrom(input.clock);
    const edited = editView(
      { ...view, title: input.title ?? view.title },
      input,
      paramsFrom(input.params),
    );
    return prepareView(ctx, edited, clock, latest);
  }

  async runAlgebraicQuery(principal: Principal, raw: unknown): Promise<QueryResult> {
    const input = queryInput.parse(unwrapJsonInput(raw, "input"));
    const { from, present: _, ...overrides } = input;
    const ctx = await this.context(principal);
    const preset = from ? ctx.pkg.views.find((v) => v.id === from) : undefined;
    if (preset && !visibleView(ctx, preset)) throw kernelErrors.notFound("视图不存在或不可见");
    const saved = from && !preset ? this.store.findArtifact(principal, from) : undefined;
    if (saved?.archived_at) throw kernelErrors.notFound("视图不存在或不可见");
    const prior = from && !preset && !saved ? this.store.findRun(principal, from) : undefined;
    if (from && !preset && !saved && !prior) {
      const metric = ctx.registry.resolve(from);
      if (metric && readable(ctx, metric))
        return {
          ok: false,
          diagnostics: [
            diagnostic(
              "PARAM_INVALID",
              "",
              `「${from}」是指标标识而非视图，请改用 metrics: ["${from}"]`,
              "请用 metrics 指定指标",
            ),
          ],
        };
      throw kernelErrors.notFound(
        `找不到视图或运行记录「${from}」，请用 catalog 核对可见视图与指标`,
      );
    }
    if (prior) {
      const payload = await this.getCrystalPayload(principal, prior.id);
      if (Object.values(overrides).every((v) => v === undefined))
        return { ok: true, payload, comparison: payload.comparison };
    }
    // A console draft may exist only in kernel_run. Inline its graph on replay rather than
    // creating a new personal metric or persisting a reference to a request-local registry.
    const inline =
      prior && !prior.view_spec && prior.unit.status !== "certified"
        ? { ...prior.unit, id: personalId("inline") }
        : undefined;
    const resolve = async (p: Principal, latest: boolean) => {
      if (saved) {
        const { runCtx, composed, unit, logic, clock } = await this.resolveArtifact(p, {
          artifact_id: saved.id,
          pin_mode: latest ? "latest" : "pinned",
        });
        return { ctx: runCtx, view: composed?.view_spec ?? standalone(unit, logic.params, clock) };
      }
      const current = p === principal && !prior ? ctx : await this.context(p);
      if (prior?.governance?.artifact_id) {
        current.artifactId = prior.governance.artifact_id;
        current.registry = this.store.resolverForArtifact(
          p,
          this.store.getArtifact(p, current.artifactId),
          current.pkg.units,
        );
      }
      if (prior && !prior.view_spec) {
        if (inline) current.registry.register(inline);
        return { ctx: current, view: standalone(inline ?? prior.unit, prior.params, prior.clock) };
      }
      const official = preset ? { ...viewSummary(preset), space: "official" as const } : undefined;
      return { ctx: current, view: prior?.view_spec ?? official };
    };
    try {
      const result = await evaluateQuery(
        {
          service: this,
          inherited: savedOrgFilters(prior?.governance),
          resolve,
          execute: (p, c, v, diff) =>
            this.audited(p, { action: "query" }, () =>
              inline && v.view_spec.metrics.some((m) => m.unit_id === inline.id)
                ? this.executeCard(
                    p,
                    c,
                    unfold(v.unit, c.registry),
                    v.view_spec.clock!,
                    v.params,
                    diff,
                  )
                : this.executeCard(p, c, v.unit, v.view_spec.clock!, v.params, diff, v),
            ),
        },
        principal,
        input,
        saved?.id,
      );
      if (!result.ok || !result.comparison) return result;
      const { payload, comparison } = result;
      this.store.attachComparison(principal.userId, payload.run_id, comparison);
      return { ...result, payload: { ...payload, comparison } };
    } catch (error) {
      if (error instanceof KernelError) return { ok: false, diagnostics: error.diagnostics };
      throw error;
    }
  }

  async analyze(
    principal: Principal,
    rawInput: unknown,
    options?: { org_override?: OrgScope },
  ): Promise<AnalyzeResult> {
    const override =
      options?.org_override !== undefined ? OrgScopeSchema.parse(options.org_override) : undefined;
    const effective =
      override?.kind === "scoped" ? narrowPrincipal(principal, override) : principal;
    return this.audited<AnalyzeResult>(effective, { action: "analyze" }, async () => {
      const ctx = await this.context(effective);
      let unit: AnalysisUnit;
      let clock: ClockSpec;
      let params: Record<string, unknown>;
      let diff: DiffSummary | undefined;
      try {
        const input = analyzeInput.parse(unwrapJsonInput(rawInput, "input"));
        if (input.mode === "view") {
          const composed = this.analyzeView(effective, ctx, input);
          const viewDiff = viewDerivedDiff(ctx, composed.view_spec);
          return this.execute(
            effective,
            ctx,
            composed.unit,
            composed.view_spec.clock!,
            composed.params,
            viewDiff,
            composed,
          );
        }
        clock = clockFrom(input.clock);
        params = paramsFrom(input.params);
        if (input.mode === "certified") {
          const found = ctx.registry.resolve(input.unit_id, input.version);
          if (found?.status !== "certified") {
            const isolated = findQuarantined(ctx.quarantined, input.unit_id, input.version);
            if (isolated) return rejected(isolated.diagnostics);
            return rejected([
              diagnostic(
                "REFERENCE_UNKNOWN",
                "",
                `认证单元「${input.unit_id}${input.version ? ` v${input.version}` : ""}」不存在`,
                "先调用 catalog 查看可用的认证单元",
              ),
            ]);
          }
          unit = found;
        } else if (input.mode === "fork") {
          const parent = ctx.registry.resolve(input.parent_id, input.parent_version);
          if (!parent) {
            const isolated = findQuarantined(
              ctx.quarantined,
              input.parent_id,
              input.parent_version,
            );
            if (isolated) return rejected(isolated.diagnostics);
          }
          unit = fork(input.parent_id, compileHybridPatches(input.patches), ctx.registry, {
            id: `${input.parent_id.slice(0, 50)}_derived`,
            title: input.title ?? `${parent?.title ?? input.parent_id}（派生）`,
            parent_version: input.parent_version,
          });
          if (parent) diff = summarizeDiff(diffUnits(parent, unit, ctx.registry));
        } else {
          const rawQuery = unwrapJsonInput(input.query, "query");
          const mergedQuery =
            input.title &&
            typeof rawQuery === "object" &&
            rawQuery !== null &&
            !Array.isArray(rawQuery) &&
            !("title" in rawQuery)
              ? { title: input.title, ...rawQuery }
              : rawQuery;
          const { lineage: _lineage, ...composed } = compileHybridUnit(mergedQuery);
          unit = { ...composed, status: "draft", space: "personal" };
        }
      } catch (error) {
        if (error instanceof KernelError) return rejected(error.diagnostics);
        throw error;
      }
      return this.execute(effective, ctx, unit, clock, params, diff);
    });
  }

  private async execute(
    principal: Principal,
    ctx: RequestContext,
    unit: AnalysisUnit,
    clock: ClockSpec,
    params: Record<string, unknown>,
    diff?: DiffSummary,
    composed?: ComposedView,
  ): Promise<Audited<AnalyzeResult>> {
    const { value, audit } = await this.executeCard(
      principal,
      ctx,
      unit,
      clock,
      params,
      diff,
      composed,
    );
    return { value: value.ok ? analyzeSuccess(value.payload) : value, audit };
  }

  private async executeCard(
    principal: Principal,
    ctx: RequestContext,
    unit: AnalysisUnit,
    clock: ClockSpec,
    params: Record<string, unknown>,
    diff?: DiffSummary,
    composed?: ComposedView,
  ): Promise<Audited<CardResult>> {
    const { catalog, manifest } = ctx.pkg;
    const unitAudit = {
      unit_id: unit.id,
      unit_version: unit.version,
      publication_version: manifest.vintage,
    };
    // Freeze floating `call` versions at execution time so saved runs and artifacts never drift.
    const executedUnit = unit.status === "certified" ? unit : pinUnitCalls(unit, ctx.registry);
    const run = await executeUnit({
      instance: this.instance,
      metric_contexts: composed?.metric_contexts,
      metric_formulas: composed?.metric_formulas,
      active_filters: composed?.active_filters,
      diff_from_certified: composed?.diff_from_certified,
      unit: executedUnit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: ctx.analysis,
      clock,
      manifest,
      params,
      require_aggregated: true,
    });
    if (!run.ok) return rejected(run.diagnostics, unitAudit);
    const { result } = run;
    const runId = randomUUID();
    const canDrill =
      !ctx.historical && ctx.viewer.capabilities.pii_drilldown && canDrilldown(result.checked);
    const out = result.checked.output.type;
    const lineage = out.layer === "cohort" ? out.drill_source : undefined;
    const overall_row = await this.computeOverallRow(
      ctx,
      executedUnit,
      clock,
      params,
      result,
      composed,
    );
    const payload = CrystalBoxPayloadSchema.parse({
      run_id: runId,
      trust_badge: composed?.trust_badge ?? BADGE_BY_STATUS[executedUnit.status],
      ...(composed && { view_spec: composed.view_spec }),
      ...(!composed &&
        executedUnit.primary_measure && { primary_measure: executedUnit.primary_measure }),
      unit_id: executedUnit.id,
      unit_version: executedUnit.version,
      title: composed?.view_spec.title ?? executedUnit.title,
      description: composed?.view_spec.description ?? executedUnit.description,
      clock,
      publication_version: manifest.vintage,
      effective_watermarks: result.meta.effective_watermarks,
      columns: result.columns,
      rows: result.rows,
      ...(overall_row && { overall_row }),
      meta: result.meta,
      narrative: result.narrative,
      ...(diff && { diff }),
      hybrid_unit: formatHybridUnit(executedUnit, { include_assertions: false }),
      params: result.checked.params,
      param_defs: executedUnit.params,
      can_drilldown: canDrill,
      ...(canDrill && lineage && { drilldown_dimensions: Object.keys(lineage.output_to_group) }),
    } satisfies CrystalBoxPayload);
    const filters = activeOrgFilters(principal);
    const governance: RunGovernanceSnapshot &
      Required<Pick<RunGovernanceSnapshot, "logic_digest" | "suppression">> = {
      logic_digest: executionDigest(executedUnit, ctx.registry, catalog, composed?.view_spec),
      ...(ctx.artifactId && { artifact_id: ctx.artifactId }),
      suppression: result.checked.suppression,
      ...(filters[0] && { org_filter: filters[0] }),
      ...(filters.length > 1 && { org_filters: filters.slice(1) }),
    };
    this.store.insertRun({
      id: runId,
      user_id: principal.userId,
      mode: composed ? "view" : MODE_BY_STATUS[executedUnit.status],
      view_spec: composed?.view_spec,
      trust_badge: payload.trust_badge,
      unit: executedUnit,
      clock,
      params: result.checked.params,
      publication_version: manifest.vintage,
      payload,
      viewer: {
        ...ctx.viewer,
        capabilities: { ...ctx.viewer.capabilities, pii_drilldown: canDrill },
      },
      governance,
      expires_at: new Date(
        this.now().getTime() + (this.options.runTtlMs ?? DEFAULT_RUN_TTL_MS),
      ).toISOString(),
    });
    return {
      value: { ok: true, payload },
      audit: {
        ...unitAudit,
        run_id: runId,
        sensitivity_tags: outputSensitivity(result.checked),
        suppressed_cell_count: result.meta.suppressed_cell_count,
        censored_count: result.meta.censored_counts.reduce((n, c) => n + (c.count ?? 0), 0),
        row_count: result.rows.length,
      },
    };
  }

  /**
   * Computes an exact DuckDB `group_by: []` benchmark row (true weighted rates, averages and
   * deduplicated totals) ONLY when zero rows/cells could be dropped or suppressed by k-anonymity
   * or strict-anonymous rules (provably immune to complementary disclosure).
   */
  private async computeOverallRow(
    ctx: RequestContext,
    executedUnit: AnalysisUnit,
    clock: ClockSpec,
    params: Record<string, unknown>,
    result: {
      columns: OutputColumn[];
      rows: KernelRow[];
      meta: ExecutionMeta;
      checked: CheckedGraph;
    },
    composed?: ComposedView,
  ): Promise<KernelRow | undefined> {
    const limited = composed?.view_spec.limit !== undefined;
    if (result.rows.length < (limited ? 1 : 2) || result.meta.suppressed_cell_count > 0)
      return undefined;
    const out = result.checked.output.type;
    if (out.layer !== "cohort" || out.from_anonymous || (limited && out.k_anonymity > 1))
      return undefined;
    const singleClock =
      result.columns.every((c) => c.role !== "clock") || result.meta.clock_points.length <= 1;
    if (!singleClock) return undefined;
    const dims = result.columns.filter((c) => c.role === "dimension");
    if (dims.length === 0) return undefined;
    if (out.k_anonymity > 1 && !dims.every((d) => out.columns[d.key]?.public_group_key))
      return undefined;
    let rollupUnit: AnalysisUnit;
    let rollupParams: Record<string, unknown>;
    try {
      if (composed) {
        const overall = prepareView(
          ctx,
          { ...composed.view_spec, group_by: [], sort: undefined, limit: undefined },
          clock,
        );
        rollupUnit = overall.unit;
        rollupParams = overall.params;
      } else {
        const dimParam = executedUnit.params.find((p) => p.type === "dimensions");
        if (!dimParam) return undefined;
        rollupUnit = executedUnit;
        rollupParams = { ...params, [dimParam.name]: [] };
      }
      const rollup = await executeUnit({
        instance: this.instance,
        unit: rollupUnit,
        catalog: ctx.pkg.catalog,
        policy: ctx.policy,
        registry: ctx.registry,
        viewer: ctx.analysis,
        clock,
        manifest: ctx.pkg.manifest,
        params: rollupParams,
        require_aggregated: true,
      });
      if (
        !rollup.ok ||
        rollup.result.rows.length !== 1 ||
        rollup.result.meta.suppressed_cell_count > 0
      )
        return undefined;
      return rollup.result.rows[0];
    } catch {
      return undefined;
    }
  }

  /**
   * Full gated payload of the caller's own unexpired run, for the Crystal-Box card. A cached
   * payload is served only while the caller's current scope covers the one it was produced under,
   * its logic closure is unchanged (an in-place edit of the vintage, such as a rewritten
   * `default_predicate`, voids it), the unit still passes the single admissibility boundary
   * (`typeCheck` under current governance) and that check enforces no suppression the recorded
   * run did not.
   */
  async getCrystalPayload(
    principal: Principal,
    runId: string,
    visited = new Set<string>(),
  ): Promise<CrystalBoxPayload> {
    if (visited.has(runId))
      throw kernelErrors.forbidden("对照运行记录存在循环引用，请重新运行分析");
    visited.add(runId);
    const run = this.store.getRun(principal, runId);
    const scopedPrincipal = narrowPrincipal(principal, savedOrgFilters(run.governance));
    const ctx = await this.context(scopedPrincipal);
    const pkg =
      run.publication_version === ctx.pkg.manifest.vintage
        ? ctx.pkg
        : await this.snapshotForVintage(run.publication_version);
    const policy = effectivePolicy(pkg, ctx.pkg);
    const viewer = principalToViewer(
      scopedPrincipal,
      policy,
      this.deptPaths(pkg),
      pkg.orgDirectory.orgsByDeptPath,
    );
    const units = pkg === ctx.pkg ? pkg.units : mergedUnits(pkg.units, ctx.pkg.units);
    const registry = run.governance?.artifact_id
      ? this.store.resolverForArtifact(
          scopedPrincipal,
          this.store.getArtifact(scopedPrincipal, run.governance.artifact_id),
          units,
        )
      : this.store.resolverFor(scopedPrincipal, units);
    const { viewer: recordedViewer, governance } = run;
    if (
      !recordedViewer ||
      !governance?.suppression ||
      !viewerSubsumes(viewer, recordedViewer, pkg.orgDirectory.orgsByDeptPath)
    )
      throw kernelErrors.forbidden("当前账号权限或治理政策已变更，请重新运行分析");
    const check = typeCheck({
      unit: run.unit,
      catalog: pkg.catalog,
      policy,
      registry,
      viewer: withoutDrilldown(viewer),
      clock: run.clock,
      manifest: pkg.manifest,
      params: run.params,
      plugin_ids: [],
      require_aggregated: true,
    });
    if (!check.ok)
      throw kernelErrors.forbidden(
        "当前账号权限或治理政策已变更，请重新运行分析",
        check.diagnostics,
      );
    if (
      executionDigest(run.unit, registry, pkg.catalog, run.view_spec) !== governance.logic_digest ||
      !suppressionSubsumes(check.checked.suppression, governance.suppression)
    )
      throw kernelErrors.forbidden("当前账号权限或治理政策已变更，请重新运行分析");
    const reference = run.payload.comparison?.reference_run_id;
    if (reference) await this.getCrystalPayload(principal, reference, visited);
    return run.payload;
  }

  async inspectRecords(principal: Principal, rawInput: unknown): Promise<DrilldownPage> {
    const runId = runIdOf(rawInput);
    return this.audited(principal, { action: "inspect_records", run_id: runId }, async () => {
      const parsed = inspectRecordsInput.safeParse(rawInput);
      if (!parsed.success)
        throw kernelErrors.validation(
          parsed.error.issues.map((i) => `${i.path.join(".") || "输入"}：${i.message}`).join("；"),
        );
      const run = this.store.getRun(principal, parsed.data.run_id);
      const scopedPrincipal = narrowPrincipal(principal, savedOrgFilters(run.governance));
      const ctx = await this.context(scopedPrincipal);
      const { page, sensitivity } = await inspectRunRecords(
        {
          principal: scopedPrincipal,
          viewer: ctx.viewer,
          store: this.store,
          catalog: ctx.pkg.catalog,
          policy: ctx.policy,
          manifest: ctx.pkg.manifest,
          registry: ctx.registry,
          instance: this.instance,
        },
        parsed.data,
      );
      return {
        value: page,
        audit: {
          unit_id: run.unit.id,
          unit_version: run.unit.version,
          publication_version: run.publication_version,
          sensitivity_tags: sensitivity,
          row_count: page.rows.length,
        },
      };
    });
  }

  /**
   * Re-executes a cached run with an overridden clock or params under the caller's live scope
   * (preserving any viewport org filter) and the run's publication vintage under live governance;
   * the recorded payload is never reused.
   */
  async rerunCard(
    principal: Principal,
    rawInput: unknown,
    options?: { org_override?: OrgScope },
  ): Promise<CardResult> {
    return this.audited<CardResult>(
      principal,
      { action: "card_rerun", run_id: runIdOf(rawInput) },
      async () => {
        const input = rerunCardInput.parse(unwrapJsonInput(rawInput, "input"));
        const run = this.store.getRun(principal, input.run_id);
        if (!run.governance)
          throw kernelErrors.conflict("历史运行记录缺少治理快照，请重新运行分析后再调整");
        const override =
          options?.org_override !== undefined
            ? OrgScopeSchema.parse(options.org_override)
            : undefined;
        const scopedPrincipal =
          override !== undefined
            ? override.kind === "scoped"
              ? narrowPrincipal(principal, override)
              : principal
            : narrowPrincipal(principal, savedOrgFilters(run.governance));
        const ctx = await this.context(scopedPrincipal);
        const pkg =
          run.publication_version === ctx.pkg.manifest.vintage
            ? ctx.pkg
            : await this.snapshotForVintage(run.publication_version);
        const historical = pkg !== ctx.pkg;
        const policy = effectivePolicy(pkg, ctx.pkg);
        const viewer = historical
          ? principalToViewer(
              scopedPrincipal,
              policy,
              this.deptPaths(pkg),
              pkg.orgDirectory.orgsByDeptPath,
            )
          : ctx.viewer;
        const { registry, quarantined } = historical
          ? this.store.loadResolver(scopedPrincipal, mergedUnits(pkg.units, ctx.pkg.units))
          : { registry: ctx.registry, quarantined: ctx.quarantined };
        const runCtx: RequestContext = {
          pkg,
          policy,
          viewer,
          analysis: historical ? withoutDrilldown(viewer) : ctx.analysis,
          registry,
          quarantined,
          historical,
        };
        let clock: ClockSpec;
        let edits: Record<string, unknown>;
        try {
          clock = input.clock === undefined ? run.clock : clockFrom(input.clock);
          edits = paramsFrom(input.params);
          if (run.view_spec || input.group_by !== undefined || input.filters !== undefined) {
            if (!run.view_spec && run.mode !== "certified")
              return rejected([
                diagnostic("PARAM_INVALID", "", "当前卡片不支持视图切片", "请使用认证指标或视图"),
              ]);
            if (run.governance.artifact_id) {
              runCtx.artifactId = run.governance.artifact_id;
              runCtx.registry = this.store.resolverForArtifact(
                scopedPrincipal,
                this.store.getArtifact(scopedPrincipal, runCtx.artifactId),
                historical ? mergedUnits(pkg.units, ctx.pkg.units) : pkg.units,
              );
            }
            const base =
              run.view_spec ??
              editView(
                {
                  id: personalId("view"),
                  title: run.payload.title,
                  space: "personal",
                  metrics: [{ unit_id: run.unit.id, version: run.unit.version }],
                },
                {},
                run.params,
              );
            const view = editView(base, input, edits);
            const composed = prepareView(runCtx, view, clock);
            return this.executeCard(
              scopedPrincipal,
              runCtx,
              composed.unit,
              clock,
              composed.params,
              viewDerivedDiff(runCtx, composed.view_spec),
              composed,
            );
          }
        } catch (error) {
          if (error instanceof KernelError) return rejected(error.diagnostics);
          throw error;
        }
        const resolved = this.liveUnit(runCtx, run.unit);
        if (!resolved.ok)
          return rejected(resolved.diagnostics, {
            unit_id: run.unit.id,
            unit_version: run.unit.version,
          });
        return this.executeCard(
          scopedPrincipal,
          runCtx,
          resolved.unit,
          clock,
          { ...run.params, ...edits },
          resolved.diff,
        );
      },
    );
  }

  /**
   * The unit a cached run re-executes as: a certified unit re-resolved by id and version from the
   * live registry (fail closed when quarantined or gone), otherwise the recorded graph itself.
   */
  private liveUnit(
    ctx: RequestContext,
    recorded: AnalysisUnit,
  ):
    | { ok: true; unit: AnalysisUnit; diff?: DiffSummary }
    | { ok: false; diagnostics: KernelDiagnostic[] } {
    if (recorded.status === "certified") {
      const unit = ctx.registry.resolve(recorded.id, recorded.version);
      if (unit?.status === "certified") return { ok: true, unit };
      const isolated = findQuarantined(ctx.quarantined, recorded.id, recorded.version);
      return {
        ok: false,
        diagnostics: isolated?.diagnostics ?? [
          diagnostic(
            "REFERENCE_UNKNOWN",
            "",
            `认证单元「${recorded.id} v${recorded.version}」已不可用`,
            "重新运行分析，或改用当前可见的认证口径",
          ),
        ],
      };
    }
    const lineage = recorded.status === "derived" ? recorded.lineage : undefined;
    const parent = lineage && ctx.registry.resolve(lineage.parent_id, lineage.parent_version);
    return {
      ok: true,
      unit: recorded,
      ...(parent && { diff: summarizeDiff(diffUnits(parent, recorded, ctx.registry)) }),
    };
  }

  /**
   * Runs a derived run's certified parent under the same clock and the params the parent declares,
   * then aligns both cards. Both sides pass the live admissibility gates.
   */
  async compareBaseline(principal: Principal, rawInput: unknown): Promise<BaselineComparison> {
    return this.audited(
      principal,
      { action: "compare_baseline", run_id: runIdOf(rawInput) },
      async () => {
        const { run_id } = runIdInput.parse(unwrapJsonInput(rawInput, "input"));
        const run = this.store.getRun(principal, run_id);
        if (run.trust_badge !== "derived")
          throw kernelErrors.validation("只有基于官方口径派生的结果可以对比官方基线");
        const scopedPrincipal = narrowPrincipal(principal, savedOrgFilters(run.governance));
        const derived = await this.getCrystalPayload(principal, run_id);
        const ctx = await this.context(scopedPrincipal);
        if (run.publication_version !== ctx.pkg.manifest.vintage)
          throw kernelErrors.conflict("该派生结果基于历史数据版本，请重新运行后再对比官方基线");
        let parent: AnalysisUnit;
        let executed: Audited<CardResult>;
        if (run.view_spec) {
          if (run.governance?.artifact_id) {
            ctx.artifactId = run.governance.artifact_id;
            ctx.registry = this.store.resolverForArtifact(
              principal,
              this.store.getArtifact(principal, ctx.artifactId),
              ctx.pkg.units,
            );
          }
          const { view } = baselineView(ctx, run.view_spec);
          const baseline = prepareView(ctx, view, run.clock);
          const ref = view.metrics[0]!;
          parent =
            view.metrics.length === 1
              ? requireMetric(ctx, ref.unit_id, ref.version)
              : baseline.unit;
          executed = await this.executeCard(
            scopedPrincipal,
            ctx,
            baseline.unit,
            run.clock,
            baseline.params,
            undefined,
            baseline,
          );
        } else {
          const lineage = run.unit.lineage;
          if (!lineage) throw kernelErrors.validation("派生卡片缺少官方基线");
          parent = requireMetric(ctx, lineage.parent_id, lineage.parent_version);
          if (parent.status !== "certified") throw kernelErrors.notFound("官方基线不可用");
          const declared = new Set(parent.params.map((p) => p.name));
          const params = Object.fromEntries(
            Object.entries(run.params).filter(([name]) => declared.has(name)),
          );
          executed = await this.executeCard(scopedPrincipal, ctx, parent, run.clock, params);
        }
        if (!executed.value.ok)
          throw kernelErrors.diagnostics(
            "官方基线无法在当前权限与治理策略下运行",
            executed.value.diagnostics,
          );
        const baseline = executed.value.payload;
        return {
          value: {
            derived_run_id: run_id,
            baseline_run_id: baseline.run_id,
            parent: { id: parent.id, version: parent.version, title: parent.title },
            baseline,
            ...baselineDeltas(derived, baseline),
          },
          audit: { ...executed.audit, run_id },
        };
      },
    );
  }

  /** Aggregate CSV of a card the caller may still view; suppressed cells export as the mark. */
  async exportCsv(principal: Principal, rawInput: unknown): Promise<CsvExportResult> {
    return this.audited(
      principal,
      { action: "export_csv", run_id: runIdOf(rawInput) },
      async () => {
        const { run_id } = runIdInput.parse(unwrapJsonInput(rawInput, "input"));
        const payload = await this.getCrystalPayload(principal, run_id);
        return {
          value: {
            run_id,
            filename: csvFilename(payload.title, run_id),
            mime_type: CSV_MIME_TYPE,
            content: crystalCsv(payload),
            row_count: payload.rows.length,
          },
          audit: {
            unit_id: payload.unit_id,
            unit_version: payload.unit_version,
            publication_version: payload.publication_version,
            suppressed_cell_count: payload.meta.suppressed_cell_count,
            row_count: payload.rows.length,
          },
        };
      },
    );
  }

  async defineMetric(principal: Principal, raw: unknown) {
    return this.audited<DefinitionResult | { ok: false; diagnostics: KernelDiagnostic[] }>(
      principal,
      { action: "define_metric" },
      async () => {
        const ctx = await this.context(principal);
        try {
          const { unit, result } = compileMetric(ctx, raw, (hint) =>
            this.store.personalIdentity(principal.userId, ctx.pkg.units, hint),
          );
          this.store.registerUnit(principal.userId, unit, ctx.pkg.units);
          return {
            value: result,
            audit: {
              unit_id: unit.id,
              unit_version: unit.version,
              publication_version: ctx.pkg.manifest.vintage,
            },
          };
        } catch (error) {
          if (error instanceof KernelError) return rejected(error.diagnostics);
          throw error;
        }
      },
    );
  }

  async certifyMetric(principal: Principal, raw: unknown) {
    if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以认证指标");
    const { metric_id, version_to_certify, validation_clock, ...input } = certifyInput.parse(raw);
    const unit = requireMetric(await this.context(principal), metric_id, version_to_certify);
    if (unit.space !== "personal") throw kernelErrors.validation("请指定个人草稿或派生指标");
    return this.crystallize(principal, {
      ...input,
      query: unit,
      validation_clock: validation_clock ?? "latest",
    });
  }

  async crystallize(principal: Principal, rawInput: unknown): Promise<CrystallizeResult> {
    return this.audited<CrystallizeResult>(principal, { action: "crystallize" }, async () => {
      if (principal.role !== "admin")
        throw kernelErrors.forbidden("只有管理员可以将分析认证为官方口径");
      const ctx = await this.context(principal);
      let unit: AnalysisUnit;
      let validationClock: ClockSpec;
      let assertions: RegressionAssertion[];
      let input: z.infer<typeof crystallizeInput>;
      try {
        input = crystallizeInput.parse(unwrapJsonInput(rawInput, "input"));
        const source = input.run_id ? this.store.getRun(principal, input.run_id) : undefined;
        const view = source?.view_spec;
        const ref =
          view?.metrics.length === 1 && !view.filters?.length ? view.metrics[0] : undefined;
        const underlying = ref ? ctx.registry.resolve(ref.unit_id, ref.version) : undefined;
        if (view && (underlying?.space !== "personal" || underlying.status === "certified"))
          return rejected([
            diagnostic(
              "LIFECYCLE_INVALID",
              "",
              "视图不能登记为认证指标",
              "请保存视图制品或提交独立指标定义",
            ),
          ]);
        unit = underlying ?? source?.unit ?? compileHybridUnit(input.query);
        validationClock = clockFrom(input.validation_clock);
        assertions = input.assertions.map((a) => ({ ...a, clock: clockFrom(a.clock) }));
      } catch (error) {
        if (error instanceof KernelError) return rejected(error.diagnostics);
        throw error;
      }
      const audit = {
        unit_id: input.id,
        unit_version: input.version,
        publication_version: ctx.pkg.manifest.vintage,
      };
      if (ctx.registry.resolve(input.id, input.version))
        return rejected(
          [
            diagnostic(
              "LIFECYCLE_INVALID",
              "",
              `单元「${input.id}」的版本 ${input.version} 已存在`,
              "已认证版本不可变，请递增版本号",
            ),
          ],
          audit,
        );
      const sealed = crystallizeUnit(unit, {
        id: input.id,
        title: input.title,
        ...(input.domain !== undefined && { domain: input.domain }),
        version: input.version,
        primary_measure: input.primary_measure,
        lift_params: input.lift_params,
        assertions,
        validation: {
          catalog: ctx.pkg.catalog,
          policy: ctx.policy,
          registry: ctx.registry,
          viewer: ctx.analysis,
          clock: validationClock,
          manifest: ctx.pkg.manifest,
          sample_params: input.sample_params,
        },
      });
      if (!sealed.ok) return rejected(sealed.diagnostics, audit);
      unit = {
        ...sealed.unit,
        ...(input.description !== undefined && { description: input.description }),
      };
      const verified = await verifyAssertions({
        instance: this.instance,
        unit,
        catalog: ctx.pkg.catalog,
        policy: ctx.policy,
        registry: ctx.registry,
        viewer: ctx.analysis,
        manifest: ctx.pkg.manifest,
        require_aggregated: true,
      });
      if (!verified.ok) return rejected(verified.diagnostics, audit);
      const failed = verified.outcomes.filter((o) => !o.passed);
      if (failed.length) {
        const result = rejected(
          failed.map((o) =>
            diagnostic(
              "LIFECYCLE_INVALID",
              "",
              `回归断言「${o.id}」未通过：期望 ${o.expected}，实际 ${o.actual === undefined ? "无匹配行" : String(o.actual)}`,
              "核对口径或断言期望值后再认证",
            ),
          ),
          audit,
        );
        return { ...result, value: { ...result.value, assertion_outcomes: verified.outcomes } };
      }
      this.store.registerUnit(principal.userId, unit, ctx.pkg.units);
      return {
        value: {
          ok: true,
          unit_id: unit.id,
          version: unit.version,
          title: unit.title,
          params: unit.params,
          assertion_outcomes: verified.outcomes,
        },
        audit,
      };
    });
  }

  private readableArtifact(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
  ): ArtifactView | undefined {
    const registry = this.store.resolverForArtifact(principal, a, ctx.pkg.units);
    if (a.view_spec && !visibleView({ ...ctx, registry }, a.view_spec)) return undefined;
    return this.artifactView(principal, a, ctx, registry);
  }

  private artifactView(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
    registry = this.store.resolverForArtifact(principal, a, ctx.pkg.units),
  ): ArtifactView {
    let drift: ArtifactView["drift"];
    try {
      drift = a.view_spec
        ? viewDrift({ ...ctx, registry }, a, a.view_spec, driftSpec(a))
        : checkArtifactDrift(driftSpec(a), registry, ctx.pkg.manifest, (unit) =>
            logicDigest(unit, registry, ctx.pkg.catalog),
          );
    } catch (error) {
      drift = {
        status: "unavailable",
        message:
          error instanceof KernelError
            ? error.diagnostics.map((d) => d.message).join("；")
            : "无法解析制品引用的单元",
      };
    }
    return {
      id: a.id,
      title: a.title,
      ...(a.description && { description: a.description }),
      owner: a.owner_id === principal.userId ? "self" : "shared",
      visibility: a.visibility,
      ...(a.view_spec && !("status" in drift) && { view_spec: a.view_spec }),
      logic_pin: a.logic_pin,
      vintage_pin: a.vintage_pin,
      clock_pin: a.clock_pin,
      archived: a.archived_at !== null,
      updated_at: a.updated_at,
      drift,
    };
  }

  async manageArtifacts(principal: Principal, rawInput: unknown) {
    const input = manageArtifactsInput.parse(unwrapJsonInput(rawInput, "input"));
    switch (input.action) {
      case "run": {
        const { action: _, ...replay } = input;
        const { resolved_pins, ...card } = await this.runArtifactCard(principal, replay);
        return {
          ...(card.ok ? analyzeSuccess(card.payload) : card),
          pin_mode: input.pin_mode,
          resolved_pins,
        };
      }
      case "save": {
        const { action: _, ...save } = input;
        return { artifact: await this.saveArtifact(principal, save) };
      }
      case "list":
        return { artifacts: await this.listArtifacts(principal, input.search) };
      case "get":
        return { artifact: await this.getArtifact(principal, input.artifact_id) };
      case "check_drift":
        return { drift: (await this.getArtifact(principal, input.artifact_id)).drift };
      case "archive":
        return { artifact: await this.archiveArtifact(principal, input.artifact_id) };
    }
  }

  /** Saves one of the caller's runs as an artifact under three independent pins. */
  async saveViewByIntent(principal: Principal, raw: unknown) {
    const { action, view_id, run_id, intent, trailing_window, advanced_pins, ...input } =
      saveViewInput.parse(raw);
    if (action === "archive") {
      if (!view_id) throw kernelErrors.validation("归档须指定 view_id");
      return this.archiveArtifact(principal, view_id);
    }
    if (!run_id) throw kernelErrors.validation("保存须指定 run_id");
    const payload = await this.getCrystalPayload(principal, run_id);
    const relative: RelativeClockSpec =
      trailing_window && trailing_window !== "latest"
        ? { kind: "trailing", unit: "month", count: trailing_window === "last_6_months" ? 6 : 12 }
        : { kind: "latest" };
    return this.saveArtifact(principal, {
      ...input,
      run_id,
      ...pinsForIntent(intent ?? "live", payload.trust_badge, relative),
      ...advanced_pins,
    });
  }

  async manageBoardForAgent(principal: Principal, boards: KernelBoardService, raw: unknown) {
    return manageBoard(this, principal, boards, raw);
  }

  async saveArtifact(principal: Principal, rawInput: unknown): Promise<ArtifactView> {
    const input = saveArtifactInput.parse(rawInput);
    const ctx = await this.context(principal);
    return this.audited(principal, { action: "artifact_save", run_id: input.run_id }, async () => {
      const run = this.store.getRun(principal, input.run_id);
      if (!run.governance)
        throw kernelErrors.conflict("历史运行记录缺少逻辑摘要快照，请重新运行后再保存制品");
      const runPkg =
        run.publication_version === ctx.pkg.manifest.vintage
          ? ctx.pkg
          : await this.snapshotForVintage(run.publication_version);
      const baseUnits =
        runPkg === ctx.pkg ? ctx.pkg.units : mergedUnits(runPkg.units, ctx.pkg.units);
      const preRegistry = run.governance.artifact_id
        ? this.store.resolverForArtifact(
            principal,
            this.store.getArtifact(principal, run.governance.artifact_id),
            baseUnits,
          )
        : runPkg === ctx.pkg
          ? ctx.registry
          : this.store.resolverFor(principal, baseUnits);
      const currentDigest = executionDigest(run.unit, preRegistry, runPkg.catalog, run.view_spec);
      if (input.logic_mode === "pinned" && currentDigest !== run.governance.logic_digest)
        throw kernelErrors.conflict(
          "分析运行后底层目录口径或依赖单元已发生变更，无法保存固定口径制品；请重新运行后再保存",
        );
      const { unit, view_spec } = this.copyRunLogic(principal, run, input.visibility);
      const saved = await this.context(principal);
      const digest = input.logic_mode === "pinned" ? run.governance.logic_digest : currentDigest;
      const artifact = this.store.insertArtifact({
        id: randomUUID(),
        owner_id: principal.userId,
        title: input.title ?? run.payload.title,
        ...(input.description && { description: input.description }),
        visibility: input.visibility,
        view_spec,
        logic_pin: buildLogicPin(
          input.logic_mode,
          unit,
          run.params,
          digest,
          saved.registry,
          view_spec,
        ),
        vintage_pin: {
          mode: input.vintage_mode,
          publication_version: run.publication_version,
          effective_watermarks: run.payload.effective_watermarks,
        },
        clock_pin: {
          mode: input.clock_mode,
          clock_spec:
            input.clock_mode === "fixed"
              ? frozenClock(run.clock, run.payload.meta.clock_points)
              : run.clock,
          ...(input.clock_mode === "relative" && {
            relative: relativeClockFrom(input.relative_clock) ?? { kind: "latest" as const },
          }),
          resolved_points: run.payload.meta.clock_points,
        },
      });
      return {
        value: this.artifactView(principal, artifact, saved),
        audit: { unit_id: unit.id, unit_version: unit.version },
      };
    });
  }

  async listArtifacts(principal: Principal, search?: string): Promise<ArtifactView[]> {
    const ctx = await this.context(principal);
    return this.store
      .listArtifacts(principal, search)
      .flatMap((a) => this.readableArtifact(principal, a, ctx) ?? []);
  }

  async getArtifact(principal: Principal, artifactId: string): Promise<ArtifactView> {
    const ctx = await this.context(principal);
    const result = this.readableArtifact(
      principal,
      this.store.getArtifact(principal, artifactId),
      ctx,
    );
    if (!result) throw kernelErrors.notFound("分析制品不存在或无权访问");
    return result;
  }

  async archiveArtifact(principal: Principal, artifactId: string): Promise<ArtifactView> {
    const ctx = await this.context(principal);
    return this.audited(principal, { action: "artifact_archive" }, async () => ({
      value: this.artifactView(principal, this.store.archiveArtifact(principal, artifactId), ctx),
    }));
  }

  /**
   * Replays an artifact with each pin resolved independently: by default every pin follows its own
   * saved mode, `pin_mode: "latest"` moves logic and vintage to latest, each override wins, and a
   * trial `clock` replaces the clock pin for this run only.
   */
  async runArtifactCard(
    principal: Principal,
    rawInput: unknown,
    options?: { org_override?: OrgScope },
  ): Promise<ArtifactRunResult> {
    const override =
      options?.org_override !== undefined ? OrgScopeSchema.parse(options.org_override) : undefined;
    const effective =
      override?.kind === "scoped" ? narrowPrincipal(principal, override) : principal;
    return this.runArtifactCardScoped(effective, rawInput);
  }

  private async runArtifactCardScoped(
    principal: Principal,
    rawInput: unknown,
  ): Promise<ArtifactRunResult> {
    const {
      runCtx,
      composed,
      unit,
      clock,
      logic,
      registry,
      latestLogic,
      latestVintage,
      trialClock,
      relativeClock,
      pkg,
    } = await this.resolveArtifact(principal, rawInput);
    let diff = composed ? viewDerivedDiff(runCtx, composed.view_spec) : undefined;
    if (!composed && unit.status === "derived" && unit.lineage) {
      const parent = registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version);
      if (parent) diff = summarizeDiff(diffUnits(parent, unit, registry));
    }
    const card = await this.audited(principal, { action: "artifact_run" }, () =>
      this.executeCard(
        principal,
        runCtx,
        composed?.unit ?? unit,
        clock,
        composed?.params ?? logic.params,
        diff,
        composed,
      ),
    );
    return {
      ...card,
      resolved_pins: {
        logic: {
          mode: latestLogic ? "latest" : "pinned",
          unit_id: unit.id,
          unit_version: unit.version,
        },
        vintage: {
          mode: latestVintage ? "latest" : "pinned",
          publication_version: pkg.manifest.vintage,
        },
        clock: {
          mode: trialClock ? "trial" : relativeClock ? "relative" : "fixed",
          clock_spec: clock,
        },
      },
    };
  }

  private async resolveArtifact(principal: Principal, rawInput: unknown) {
    const input = artifactRunInput.parse(unwrapJsonInput(rawInput, "input"));
    let trialClock: ClockSpec | undefined;
    try {
      trialClock = input.clock === undefined ? undefined : clockFrom(input.clock);
    } catch (error) {
      if (error instanceof KernelError)
        throw kernelErrors.diagnostics("观察时钟 clock 不合法", error.diagnostics);
      throw error;
    }
    const ctx = await this.context(principal);
    const artifact = this.store.getArtifact(principal, input.artifact_id);
    const { logic_pin: logic, vintage_pin: vintage, clock_pin: clockPin } = artifact;
    const latestLogic = input.logic_override
      ? input.logic_override === "latest"
      : input.pin_mode === "latest" || logic.mode === "follow";
    const latestVintage = input.vintage_override
      ? input.vintage_override === "latest"
      : input.pin_mode === "latest" || vintage.mode === "latest";
    const relativeClock = input.clock_override
      ? input.clock_override === "relative"
      : clockPin.mode === "relative";
    const pkg = latestVintage
      ? ctx.pkg
      : await this.snapshotForVintage(vintage.publication_version);
    const registry = this.store.resolverForArtifact(
      principal,
      artifact,
      latestLogic
        ? ctx.pkg.units
        : pkg === ctx.pkg
          ? pkg.units
          : mergedUnits(pkg.units, ctx.pkg.units),
    );
    const historical = pkg !== ctx.pkg;
    const policy = effectivePolicy(pkg, ctx.pkg);
    const viewer = historical
      ? principalToViewer(principal, policy, this.deptPaths(pkg), pkg.orgDirectory.orgsByDeptPath)
      : ctx.viewer;
    const runCtx: RequestContext = {
      pkg,
      policy,
      viewer,
      analysis: historical ? withoutDrilldown(viewer) : ctx.analysis,
      registry,
      quarantined: ctx.quarantined,
      historical,
    };
    const trialOrFixed =
      trialClock ??
      (relativeClock ? undefined : frozenClock(clockPin.clock_spec, clockPin.resolved_points));
    let composed = artifact.view_spec
      ? prepareView(runCtx, artifact.view_spec, trialOrFixed ?? { kind: "latest" }, latestLogic)
      : undefined;
    const unit =
      composed?.unit ??
      (latestLogic
        ? registry.resolve(logic.unit_id)
        : registry.resolve(logic.unit_id, logic.unit_version));
    if (!unit) {
      const isolated = findQuarantined(
        ctx.quarantined,
        logic.unit_id,
        latestLogic ? undefined : logic.unit_version,
      );
      if (isolated)
        throw kernelErrors.conflict(isolated.diagnostics.map((d) => d.message).join("；"));
      throw kernelErrors.notFound("制品引用的分析单元不存在或对当前账号不可见");
    }
    if (!latestLogic && logic.logic_digest) {
      const currentDigest = executionDigest(unit, registry, pkg.catalog, composed?.view_spec);
      if (currentDigest !== logic.logic_digest)
        throw kernelErrors.conflict(
          "制品锁定的分析逻辑闭包已发生漂移，拒绝静默按新口径重放；请改用 logic_override: 'latest' 显式按最新口径运行",
        );
    }
    const clock =
      trialOrFixed ??
      resolveArtifactClock(
        { mode: "relative", spec: clockPin.relative ?? { kind: "latest" } },
        unit,
        registry,
        pkg.manifest,
      );
    if (composed) {
      if (artifact.owner_id !== principal.userId && composed.trust_badge !== "certified")
        runCtx.artifactId = artifact.id;
      if (!trialOrFixed && clock.kind !== "latest")
        composed = prepareView(runCtx, composed.view_spec, clock);
    }
    return {
      runCtx,
      composed,
      unit,
      clock,
      logic,
      registry,
      latestLogic,
      latestVintage,
      trialClock,
      relativeClock,
      pkg,
    };
  }

  /** Views (pins and live drift) of the artifacts the caller may read; the rest are omitted. */
  async describeArtifacts(
    principal: Principal,
    ids: readonly string[],
  ): Promise<Map<string, ArtifactView>> {
    const ctx = await this.context(principal);
    const views = new Map<string, ArtifactView>();
    for (const id of new Set(ids)) {
      const record = this.store.findArtifact(principal, id);
      const view = record && this.readableArtifact(principal, record, ctx);
      if (view) views.set(id, view);
    }
    return views;
  }

  /** Structural diff from the unit one of the caller's runs of an artifact executed to another's. */
  async diffArtifactRuns(
    principal: Principal,
    artifactId: string,
    baseRunId: string,
    runId: string,
  ): Promise<DiffSummary> {
    const artifact = this.store.getArtifact(principal, artifactId);
    const pkg = await this.snapshot();
    const registry = this.store.resolverForArtifact(principal, artifact, pkg.units);
    return summarizeDiff(
      diffUnits(
        this.store.getRun(principal, baseRunId).unit,
        this.store.getRun(principal, runId).unit,
        registry,
      ),
    );
  }

  /** Organizations and departments inside the caller's org grant, from sources it may read. */
  async getOrgDirectory(principal: Principal): Promise<KernelOrgDirectoryView> {
    const pkg = await this.snapshot();
    const viewer = principalToViewer(
      principal,
      pkg.policy,
      this.deptPaths(pkg),
      pkg.orgDirectory.orgsByDeptPath,
    );
    const visible = policyForViewer(pkg.catalog, pkg.policy, withoutDrilldown(viewer));
    return pkg.orgDirectory.visibleDirectory(principal, new Set(Object.keys(visible.sources)));
  }

  /**
   * Governed candidate values for a filterable dimension across `source_ids`.
   * Executes through the single `@pa/kernel` pipeline so RLS, `default_predicate`,
   * `safe_slice_dimensions` and k-anonymity suppression are never bypassed.
   */
  async listDimensionValues(
    principal: Principal,
    rawInput: unknown,
    options?: { uncapped: boolean },
  ): Promise<Scalar[]> {
    const input = dimensionValuesInput.parse(unwrapJsonInput(rawInput, "input"));
    const viewerPrincipal =
      input.org_override?.kind === "scoped"
        ? narrowPrincipal(principal, input.org_override)
        : principal;
    const ctx = await this.context(viewerPrincipal);
    const { catalog, manifest } = ctx.pkg;
    const visible = policyForViewer(catalog, ctx.policy, ctx.analysis);
    const granted = new Set(ctx.viewer.capabilities.sensitivities);
    const sources = [...new Set(input.source_ids)]
      .map((id) => ({ id, spec: catalog.sources[id], vis: visible.sources[id] }))
      .filter((entry) => entry.spec?.role !== "entity_survival");
    if (!sources.length) return [];
    let orderedValues: readonly string[] | undefined;
    for (const { id, spec, vis } of sources) {
      if (!spec || !vis) return [];
      const col = spec.columns[input.column];
      const colPolicy = vis.columns[input.column];
      if (
        !col ||
        !colPolicy ||
        col.pii ||
        colPolicy.pii ||
        col.identity ||
        (col.scalar !== "string" && col.scalar !== "boolean") ||
        colPolicy.sensitivity.some((tag) => !granted.has(tag))
      )
        return [];
      if (
        vis.privacy_tier === "strict_anonymous" &&
        !safeSliceDimensions(spec, vis).includes(input.column)
      )
        return [];
      if (!orderedValues && col.ordered_values?.length) orderedValues = col.ordered_values;
      if (!Object.hasOwn(catalog.sources, id)) return [];
    }
    if (orderedValues) return [...orderedValues];
    const probe =
      sources.find((s) => s.vis?.privacy_tier === "strict_anonymous")?.spec ?? sources[0]!.spec!;
    const time =
      probe.role === "entity_event"
        ? ({ mode: "all_history" } as const)
        : ({ mode: "latest_on_or_before", point: { kind: "clock" } } as const);
    const unit = parseUnit(
      probe.privacy_tier === "strict_anonymous"
        ? {
            id: "dim_values_probe",
            title: "维度候选取值",
            version: "1",
            status: "draft",
            space: "personal",
            params: [],
            nodes: [
              {
                id: "agg",
                op: "survey_summarize",
                source: probe.id,
                time,
                group_by: [input.column],
                measures: { n: { op: "count", title: "计数" } },
              },
            ],
            output: "agg",
          }
        : {
            id: "dim_values_probe",
            title: "维度候选取值",
            version: "1",
            status: "draft",
            space: "personal",
            params: [],
            nodes: [
              { id: "base", op: "scan", source: probe.id, time },
              {
                id: "agg",
                op: "aggregate",
                input: "base",
                group_by: [input.column],
                measures: { n: { op: "count", title: "计数" } },
              },
            ],
            output: "agg",
          },
    );
    const run = await executeUnit({
      instance: this.instance,
      unit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: ctx.analysis,
      clock: { kind: "latest" },
      manifest,
      require_aggregated: true,
    });
    if (!run.ok) return [];
    return run.result.rows
      .flatMap((row) => {
        const cell = row[input.column];
        const count = row.n;
        if (
          !cell ||
          cell.suppressed ||
          !count ||
          count.suppressed ||
          (typeof cell.value !== "string" && typeof cell.value !== "boolean")
        )
          return [];
        return [{ value: cell.value, count: typeof count.value === "number" ? count.value : 0 }];
      })
      .toSorted(
        (a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value), "zh-CN"),
      )
      .slice(0, options?.uncapped ? undefined : 100)
      .map((entry) => entry.value);
  }

  /** The `current` publication, its retained history and the governance the caller reads under. */
  async getLiveGovernanceInfo(principal: Principal): Promise<LiveGovernanceInfo> {
    const pkg = await this.snapshot();
    const viewer = principalToViewer(
      principal,
      pkg.policy,
      this.deptPaths(pkg),
      pkg.orgDirectory.orgsByDeptPath,
    );
    const visible = policyForViewer(pkg.catalog, pkg.policy, withoutDrilldown(viewer));
    return {
      publication_version: pkg.manifest.vintage,
      published_at: pkg.manifest.published_at,
      watermarks: Object.fromEntries(
        Object.entries(pkg.manifest.watermarks).filter(([id]) =>
          Object.hasOwn(visible.sources, id),
        ),
      ),
      sensitivities: policySensitivities(visible),
      history_vintages: await this.historyVintages(),
    };
  }

  private async historyVintages(): Promise<string[]> {
    let dir: string;
    try {
      dir = await resolveInside(this.options.dataDir, "versions");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && VINTAGE_RE.test(e.name) && !/^\.+$/.test(e.name))
      .map((e) => e.name)
      .sort()
      .reverse();
  }

  /** Admin-only aggregates over `kernel_audit_log`. */
  getAuditOverview(principal: Principal, rawQuery: unknown = {}): KernelAuditOverview {
    if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以查看审计用量");
    const { days, ...filter } = auditOverviewInput.parse(rawQuery ?? {});
    return this.store.auditOverview({
      ...filter,
      since: new Date(this.now().getTime() - days * DAY_MS).toISOString(),
    });
  }

  /**
   * Governance vocabulary of the last loaded `current` publication, for account, grant and
   * glossary services: its sensitivity domains, and the sources, columns and certified units a
   * viewer holding no grants can see.
   */
  governance(): GovernanceDirectory {
    return {
      sensitiveDomains: () => {
        const domains = policySensitivities(this.livePackage().policy).map((id) => ({ id }));
        const detail = {
          id: "restricted_detail",
          allowed_roles: ["analyst", "admin"] as const,
        };
        return domains.some((d) => d.id === detail.id)
          ? domains.map((d) => (d.id === detail.id ? detail : d))
          : [...domains, detail];
      },
      hasPublicMember: (id) => this.publicMemberIds().has(id),
    };
  }

  private livePackage(): KernelPackage {
    if (!this.current) throw new Error("Kernel publication is not loaded");
    return this.current;
  }

  private publicMemberIds(): ReadonlySet<string> {
    const pkg = this.livePackage();
    const certified = this.store.certifiedUnitCount();
    if (this.publicMembers?.pkg === pkg && this.publicMembers.certified === certified)
      return this.publicMembers.ids;
    const visible = policyForViewer(pkg.catalog, pkg.policy, PUBLIC_VIEWER);
    const { registry } = this.store.loadResolver(PUBLIC_PRINCIPAL, pkg.units);
    const ids = new Set([
      ...Object.entries(visible.sources).flatMap(([id, source]) => [
        id,
        ...Object.entries(source.columns).flatMap(([name, c]) => (c.pii ? [] : [name])),
      ]),
      ...registry
        .listCertified()
        .filter((u) =>
          unitVisibleToViewer(u, registry, pkg.catalog, pkg.policy, pkg.manifest, PUBLIC_VIEWER),
        )
        .map((u) => u.id),
    ]);
    this.publicMembers = { pkg, certified, ids };
    return ids;
  }
}
