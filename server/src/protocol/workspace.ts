import type {
  CanonicalHybridUnit,
  CardHierarchy,
  CardMetricOption,
  CardSourceColumn,
  CardSourceMeta,
  ClockSpec,
  CrystalDimensionOption,
  Definition,
  DefinitionDiff,
  MetricRef,
  MetricSql,
  OrgScope,
  OrgScopeLevel,
  ParamDef,
  PrivacyTier,
  QuantityKind,
  Scalar,
  ScalarType,
  SourceRole,
  TimeGrain,
  TrustBadge,
  ViewSpec,
} from "@pa/kernel/protocol";

/** The published sources, metrics and views a caller may work with, and their governance. */

interface WorkspaceColumn extends CardSourceColumn {
  filterable?: boolean;
  enumerable?: boolean;
  description?: string;
  quantity?: QuantityKind;
}

export interface WorkspaceSource extends CardSourceMeta {
  title: string;
  description?: string;
  time_grain: TimeGrain;
  watermark: string | null;
  hierarchies?: CardHierarchy[];
  org_context?: string;
  org_scope_level?: OrgScopeLevel;
  k_anonymity?: number;
  columns: WorkspaceColumn[];
}

export type OfficialViewSummary = Omit<ViewSpec, "space">;

export interface WorkspaceUnit extends CardMetricOption {
  domain?: string;
  version: string;
  description?: string;
  supports_group_by: boolean;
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
  metric: WorkspaceUnit & { status: TrustBadge; space: "personal" | "certified" };
  reading: Definition;
  recipe: CanonicalHybridUnit;
  sql: MetricSql;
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
  group_by?: string[];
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

/** Column metadata exposed to administrators when configuring access packs (no row data). */
export interface AdminCatalogColumn {
  name: string;
  title: string;
  scalar: ScalarType;
  pii: boolean;
  structural: boolean;
  identity?: boolean;
  hidden?: boolean;
  description?: string;
}

/** Source metadata exposed to administrators when configuring access packs (no row data). */
export interface AdminCatalogSource {
  org_scope_level?: OrgScopeLevel;
  id: string;
  title: string;
  role: SourceRole;
  privacy_tier: PrivacyTier;
  time_grain: TimeGrain;
  supports_drilldown: boolean;
  k_anonymity?: number;
  safe_slice_dimensions?: string[];
  columns: AdminCatalogColumn[];
}

/** Certified metric metadata exposed to administrators for glossary and governance management. */
export interface AdminCatalogMetric {
  id: string;
  title: string;
  domain?: string;
  version: string;
}

export interface LiveGovernanceInfo {
  health?: { metrics: number; views: number; assertions: number; quarantined: number };
  publication_version: string;
  published_at: string;
  /** Watermarks of the sources the caller may read. */
  watermarks: Record<string, string>;
  /** Immutable publications retained for pinned replays, newest first. */
  history_vintages: string[];
  /** Live catalog schema metadata for administrators configuring access packs and governance. */
  catalog_sources?: AdminCatalogSource[];
  /** Live certified metric metadata for administrators managing business terms. */
  catalog_metrics?: AdminCatalogMetric[];
}
