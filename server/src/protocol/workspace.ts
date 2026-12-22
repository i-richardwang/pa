import type {
  CardSourceColumn,
  CardSourceMeta,
  ParamDef,
  QuantityKind,
  TimeGrain,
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

export interface WorkspaceUnit {
  domain?: string;
  primary_measure?: string;
  id: string;
  version: string;
  title: string;
  description?: string;
  params: ParamDef[];
  output: string;
  node_ids: { id: string; op: string; label?: string }[];
}

/** Certified units the caller can see, with the regression coverage the console catalog shows. */
export interface CertifiedUnitView extends WorkspaceUnit {
  sources: string[];
  calls: { unit_id: string; version?: string }[];
  assertion_count: number;
}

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
