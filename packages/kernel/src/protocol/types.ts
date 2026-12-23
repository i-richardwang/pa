import type { z } from "zod";
import type {
  ScalarTypeSchema,
  ScalarSchema,
  QuantityKindSchema,
  TimeGrainSchema,
  TrustBadge,
  TimeUnit,
} from "./schema_primitives.ts";
export type ScalarType = z.infer<typeof ScalarTypeSchema>;
export type QuantityKind = z.infer<typeof QuantityKindSchema>;
export const PRIVACY_TIERS = ["governed_business", "strict_anonymous"] as const;
export type PrivacyTier = (typeof PRIVACY_TIERS)[number];
export const SOURCE_ROLES = [
  "entity_state",
  "entity_event",
  "entity_survival",
  "org_aggregate",
  "anonymous_survey",
  "process_event",
] as const;
export type SourceRole = (typeof SOURCE_ROLES)[number];
export type TimeGrain = z.infer<typeof TimeGrainSchema>;
export type Scalar = z.infer<typeof ScalarSchema>;

export const DIAGNOSTIC_CODES = [
  "GRAPH_INVALID",
  "REFERENCE_UNKNOWN",
  "PARAM_INVALID",
  "TYPE_MISMATCH",
  "DOMAIN_VIOLATION",
  "COLUMN_CONFLICT",
  "TIME_BINDING_INVALID",
  "CLOCK_INVALID",
  "CATALOG_INVALID",
  "PII_UNAUTHORIZED",
  "IDENTITY_LEAK_FORBIDDEN",
  "ANONYMOUS_ENTITY_JOIN_FORBIDDEN",
  "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
  "STRICT_ANONYMOUS_GROUP_FORBIDDEN",
  "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
  "ORG_ATTRIBUTION_AMBIGUOUS",
  "SENSITIVITY_UNAUTHORIZED",
  "ADDITIVITY_VIOLATION",
  "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
  "LIFECYCLE_INVALID",
  "SYNTAX_ERROR",
  "RESULT_TOO_LARGE",
] as const;
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

export type DiagnosticDisposition = "retry_with_fix" | "stop_and_explain";

export interface KernelDiagnostic {
  code: DiagnosticCode;
  /** Graph node the diagnostic belongs to, or `""` for unit-level problems. */
  node_id: string;
  message: string;
  suggestion: string;
  /** Steers calling agents: repair and continue, or stop the blocked part and explain. */
  disposition?: DiagnosticDisposition;
}

const TERMINAL_DIAGNOSTIC_CODES: ReadonlySet<DiagnosticCode> = new Set([
  "PII_UNAUTHORIZED",
  "SENSITIVITY_UNAUTHORIZED",
  "CATALOG_INVALID",
]);

export function defaultDisposition(code: DiagnosticCode): DiagnosticDisposition {
  return TERMINAL_DIAGNOSTIC_CODES.has(code) ? "stop_and_explain" : "retry_with_fix";
}

export class KernelError extends Error {
  readonly diagnostics: KernelDiagnostic[];
  constructor(diagnostics: KernelDiagnostic[]) {
    super(diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    this.name = "KernelError";
    this.diagnostics = diagnostics;
  }
}

export function diagnostic(
  code: DiagnosticCode,
  node_id: string,
  message: string,
  suggestion: string,
  disposition: DiagnosticDisposition = defaultDisposition(code),
): KernelDiagnostic {
  return { code, node_id, message, suggestion, disposition };
}

export interface KernelCell {
  value: Scalar;
  suppressed?: true;
}
export type KernelRow = Record<string, KernelCell>;

export interface OutputColumn {
  key: string;
  title: string;
  scalar: ScalarType;
  role: "clock" | "dimension" | "measure";
  quantity?: QuantityKind;
  ordered_values?: string[];
  suppressible: boolean;
}

export interface CensoredCount {
  node_id: string;
  clock_label: string;
  /** `null` when a k-guarded stream had fewer than k (but some) immature samples. */
  count: number | null;
  suppressed?: true;
  amount: number;
  unit: TimeUnit;
}

export interface ExecutionMeta {
  vintage: string;
  clock_points: string[];
  effective_watermarks: Record<string, string>;
  censored_counts: CensoredCount[];
  suppressed_cell_count: number;
}

/** Own-property lookup on a plain record, immune to `Object.prototype` keys like `constructor`. */
export const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

export interface CaliberFormulaRef {
  unit_id: string;
  version: string;
  title: string;
  status: NarrativeReport["trust_badge"];
  summary: string;
  source?: string;
  time_window?: string;
  org_context?: string;
  children?: CaliberFormulaRef[];
}
export interface CaliberMetricItem {
  key: string;
  title: string;
  formula: string;
  source?: string;
  time_window?: string;
  org_context?: string;
  refs: CaliberFormulaRef[];
}
export interface CaliberStage {
  stage: string;
  detail: string;
}
export interface CaliberCard {
  diff_highlight?: string;
  metrics: CaliberMetricItem[];
  exploration_stages?: CaliberStage[];
  scope: string[];
  filters: string[];
  time_and_org: string;
  notices: string[];
  watermarks: { source: string; through: string }[];
}

export interface NarrativeReport {
  caliber: CaliberCard;
  title: string;
  trust_badge: TrustBadge;
  diff_from_certified?: string;
  effective_dates: Record<string, string>;
  steps: string[];
}

/** What each kind of computation step does, for readers of a step its author left unnamed. */
export const STEP_TITLE = {
  scan: "读取数据",
  filter: "筛选",
  dedupe: "去重",
  join: "关联",
  union: "合并",
  attach_survival: "核对在职状态",
  derive: "计算",
  aggregate: "汇总",
  window: "逐期计算",
  safe_ratio: "计算比率",
  survey_summarize: "汇总问卷",
  sort_limit: "排序并截取",
  select: "整理结果",
  call: "引用指标",
};
