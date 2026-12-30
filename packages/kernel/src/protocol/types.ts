import { z } from "zod";
import type {
  ScalarTypeSchema,
  ScalarSchema,
  QuantityKindSchema,
  TimeGrainSchema,
  ValueUnit,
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
  "ACCESS_UNAUTHORIZED",
  "ADDITIVITY_VIOLATION",
  "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
  "LIFECYCLE_INVALID",
  "SYNTAX_ERROR",
  "RESULT_TOO_LARGE",
] as const;
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

export const DiagnosticDispositionSchema = z.enum([
  "retry_with_fix",
  "stop_and_explain",
  "ask_user",
]);
export type DiagnosticDisposition = z.infer<typeof DiagnosticDispositionSchema>;

/** Replacing a ranking changes which rows enter the result. Only the reader can choose it. */
export const RankingConflictSchema = z.strictObject({
  limit: z.number().int().positive(),
  removed: z.array(z.string().min(1)),
  options: z.array(z.strictObject({ key: z.string().min(1), title: z.string() })),
});
export type RankingConflict = z.infer<typeof RankingConflictSchema>;

export interface KernelDiagnostic {
  code: DiagnosticCode;
  /** Graph node the diagnostic belongs to, or `""` for unit-level problems. */
  node_id: string;
  message: string;
  suggestion: string;
  disposition?: DiagnosticDisposition;
  ranking?: RankingConflict;
}

const TERMINAL_DIAGNOSTIC_CODES: ReadonlySet<DiagnosticCode> = new Set([
  "PII_UNAUTHORIZED",
  "ACCESS_UNAUTHORIZED",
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

export const RecordKindSchema = z.enum(["people", "records", "denominator"]);
export type RecordKind = z.infer<typeof RecordKindSchema>;

export interface ColumnDrilldown {
  kind: RecordKind;
  dimensions: string[];
  /** Dropping groups can change whether there is exactly one record per person. */
  overall?: RecordKind;
}

export interface OutputColumn {
  attribution?: {
    kind: "additive" | "additive_signed" | "weighted_ratio";
    default_dimension: string;
  };
  drilldown?: ColumnDrilldown;
  /** What the measure counts, independent of the fields this viewer may read. */
  record_basis?: RecordKind;
  records_unavailable?: "permission" | "stale" | "unsupported";
  key: string;
  title: string;
  scalar: ScalarType;
  role: "clock" | "dimension" | "measure";
  quantity?: QuantityKind;
  value_unit?: ValueUnit;
  ordered_values?: string[];
  suppressible: boolean;
}

export interface ExecutionMeta {
  vintage: string;
  clock_points: string[];
  effective_watermarks: Record<string, string>;
  suppressed_cell_count: number;
}

/** Own-property lookup on a plain record, immune to `Object.prototype` keys like `constructor`. */
export const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;
