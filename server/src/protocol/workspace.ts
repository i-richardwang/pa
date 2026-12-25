import type {
  CanonicalHybridUnit,
  CardHierarchy,
  CardMetricOption,
  CrystalDimensionOption,
  CardSourceColumn,
  CardSourceMeta,
  ClockSpec,
  Definition,
  DefinitionDiff,
  MetricRef,
  OrgScope,
  ParamDef,
  QuantityKind,
  Scalar,
  ScalarType,
  TimeGrain,
  TrustBadge,
  ViewSpec,
} from "@pa/kernel/protocol";
import type { Role, SensitivityDomainMeta } from "./accounts.ts";

/** The published sources, metrics and views a caller may work with, and their governance. */

interface WorkspaceColumn extends CardSourceColumn {
  description?: string;
  quantity?: QuantityKind;
}

export interface WorkspaceSource extends CardSourceMeta {
  title: string;
  time_grain: TimeGrain;
  watermark: string | null;
  hierarchies?: CardHierarchy[];
  org_context?: string;
  k_anonymity?: number;
  columns: WorkspaceColumn[];
  /** Columns the caller may not read: real-name or sensitive without a grant. */
  withheld_columns: string[];
  withheld_titles?: Record<string, string>;
  withheld_reasons?: Record<string, string>;
  sensitivity_titles?: string[];
}

export type OfficialViewSummary = Omit<ViewSpec, "space">;

export interface WorkspaceUnit extends CardMetricOption {
  domain?: string;
  version: string;
  description?: string;
  params: ParamDef[];
  output: string;
}

/** A certified unit the caller can see, with what it reads. */
export interface CertifiedUnitView extends WorkspaceUnit {
  sources: string[];
  calls: { unit_id: string; version?: string }[];
}

/** A metric in full: what it computes, how it is written and what depends on it. */
export interface MetricInspection {
  dimensions: CrystalDimensionOption[];
  /** Output dimensions a user cannot remove, including periods required for valid aggregation. */
  fixed_dimensions?: { key: string; title: string; scalar: ScalarType }[];
  metric: WorkspaceUnit & { status: TrustBadge; space: "personal" | "project" | "certified" };
  reading: Definition;
  recipe: CanonicalHybridUnit;
  /** The official metric it was derived from. Like `diff`, absent where the caller may not read it. */
  derived_from?: MetricRef;
  diff?: DefinitionDiff;
  /** Every source it reads, itself or through a metric it calls. */
  sources: string[];
  /** The metrics it calls when it runs. */
  calls: { unit_id: string; version?: string; title: string; sources: string[] }[];
  /** The metrics that call it when they run. */
  downstream: WorkspaceUnit[];
  official_views: OfficialViewSummary[];
  /** `official_views`: the official views whose saved copies put the metric on the board. */
  boards: { id: string; title: string; official_views: string[] }[];
}

/** One cell of one run of a metric, named so that the same run finds it again. */
export interface FigureSpec {
  /** Fixed points: a figure on record never moves with the data. */
  clock: ClockSpec;
  /** Every parameter of the run, defaults included. */
  params: Record<string, unknown>;
  /** The one row to look at, when the result has several. */
  row_where?: Record<string, Scalar>;
  column: string;
  /** The part of the organization the run read. */
  org_scope: OrgScope;
}

/** One figure a metric is certified on. */
export type CertificationEvidence =
  /** 0 records an exact integer, "units" a figure rounded to ones in the base unit. */
  | { basis: "attested"; figure: FigureSpec; expect: number; decimals: number | "units" }
  /** What the metric itself gave when certified, to hold later versions of the data against. */
  | { basis: "snapshot"; figure: FigureSpec; value: number };

/** The evidence an official version was certified on, for administrators only. */
export interface CertificationRecordView {
  unit_id: string;
  unit_version: string;
  logic_digest: string;
  certified_by: string;
  certified_at: string;
  publication_version: string;
  /** What the certifier could see; the figures hold for that part of the organization. */
  org_scope: OrgScope;
  evidence: CertificationEvidence[];
}

/**
 * What stands behind an official version. One of the semantic package is verified with each release
 * and has no record here; one certified in the console has, unless it predates such records.
 */
export type CertificationSource =
  | { source: "package" }
  | { source: "certified"; record?: CertificationRecordView };

/** Without an allowed_roles restriction, every role may hold the domain. */
export interface GrantableSensitivity {
  id: string;
  title?: string;
  description?: string;
  allowed_roles?: readonly Role[];
}

export interface LiveGovernanceInfo {
  health?: { metrics: number; views: number; assertions: number; quarantined: number };
  /** Only administrators receive the grant vocabulary. */
  grantable_sensitivities: GrantableSensitivity[];
  sensitivity_domain_meta?: SensitivityDomainMeta;
  publication_version: string;
  published_at: string;
  /** Watermarks of the sources the caller may read. */
  watermarks: Record<string, string>;
  /** Sensitivity domains of the governance the caller reads under. */
  sensitivities: string[];
  /** Immutable publications retained for pinned replays, newest first. */
  history_vintages: string[];
}
