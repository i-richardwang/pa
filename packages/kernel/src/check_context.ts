import type { Catalog, PublicationManifest, SourceSpec } from "./catalog.ts";
import type { GraphNode, AnalysisUnit, ParamDef, UnitResolver } from "./ir.ts";
import type { CallOrigin } from "./linker.ts";
import type { GovernancePolicy } from "./policy.ts";
import type { AggregateSuppression, UnionFlag } from "./suppression.ts";
import type { ClockPoint, ClockSpec } from "./temporal.ts";
import type {
  RelationType,
  ViewerContext,
  OutputColumn,
  SuppressionContract,
  KernelDiagnostic,
} from "./types.ts";
export type RlsPlan =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "scoped"; orgs: string[]; dept_paths: string[] };

export interface ScanPlan {
  source: SourceSpec;
  projected: { name: string; pseudonym: boolean }[];
  rls: RlsPlan;
  /** The read is evaluated once per clock point. */
  clock_relative: boolean;
  /** Live `k_anonymity` of the source under the policy it was read with. */
  k_anonymity: number;
}

export interface JoinPlan {
  cross_left: boolean;
  cross_right?: boolean;
  align_clock: boolean;
  right_columns: { from: string; to: string }[];
  /** Right-side suppression flags, renamed when a self-join would collide with the left side. */
  right_flags: { from: string; to: string }[];
  horizon?: { watermark?: string; flag?: string };
}

export interface CheckedNode {
  node: GraphNode;
  type: RelationType;
  /** Compiler must cross join the (unclocked) input with `__clock_points`. */
  cross_clock?: boolean;
  /** Per-input cross flags for unions. */
  union_cross?: boolean[];
  /** Source read of `scan`, `survey_summarize` and `attach_survival`. */
  scan?: ScanPlan;
  join?: JoinPlan;
  suppression?: AggregateSuppression;
  union_flags?: UnionFlag[];
  /** Set on callee nodes inlined for a `call`; the call node itself aliases `alias_of`. */
  origin?: CallOrigin;
  alias_of?: string;
  callee?: CallOrigin;
  input_types: RelationType[];
}

export interface CheckedGraph {
  unit: AnalysisUnit;
  catalog: Catalog;
  viewer: ViewerContext;
  manifest: PublicationManifest;
  nodes: CheckedNode[];
  output: CheckedNode;
  clock: { spec: ClockSpec; points: ClockPoint[]; vectorized: boolean; anchor_source?: string };
  params: Record<string, unknown>;
  param_defs: ParamDef[];
  output_columns: OutputColumn[];
  effective_watermarks: Record<string, string>;
  /** Every k-anonymity threshold the graph enforces; a cached result is valid only under it. */
  suppression: SuppressionContract;
}

export type CheckResult =
  | { ok: true; checked: CheckedGraph }
  | { ok: false; diagnostics: KernelDiagnostic[] };

export interface CheckInput {
  unit: AnalysisUnit;
  /** Immutable physical schema: tables, grain, keys, types and frozen default predicates. */
  catalog: Catalog;
  /** Live governance the catalog is read under (defaults to the catalog's inline policy). */
  policy?: GovernancePolicy;
  registry: UnitResolver;
  viewer: ViewerContext;
  clock: ClockSpec;
  manifest: PublicationManifest;
  params?: Record<string, unknown>;
  /** Reject entity-layer outputs even without k-anonymity. */
  require_aggregated?: boolean;
}
