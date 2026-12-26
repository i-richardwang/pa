import type { Catalog, Publication, SourceSpec } from "./catalog.ts";
import type { MeasureSpec, Expr, GraphNode, AnalysisUnit, UnitResolver } from "./ir.ts";
import type { OrderSpec, ParamDef } from "../protocol/schema_primitives.ts";
import type { CalledUnit, CallOrigin } from "./linker.ts";
import type { GovernancePolicy } from "./policy_validate.ts";
import type { AggregateSuppression, UnionFlag, WindowFlag } from "./suppression.ts";
import type { ClockPoint } from "./temporal.ts";
import type { ClockSpec } from "../protocol/clock.ts";
import type {
  AnalysisViewer,
  DrilldownViewer,
  OrgClause,
  RelationType,
  SuppressionContract,
  ViewerContext,
} from "./types.ts";
import type { OutputColumn, KernelDiagnostic } from "../protocol/types.ts";
/** The node right after which a condition on a column must hold, and the column's name there. */
export interface ColumnOrigin {
  node: string;
  column: string;
  /** Original fields when a partition moves a predicate downstream of the read. */
  fields?: { node: string; column: string }[];
}

/**
 * One independently counted population. An entity relation is exactly one; a cohort result
 * combines one per aggregated branch, and a population-wide condition must hold in each.
 */
export interface PopulationCohort {
  /** Scans and survey summaries whose rows decide who is counted, as a union needs all of them. */
  reads: string[];
  /**
   * Every column of the current rows, including ones projected away, to each origin a condition on
   * it must reach. An empty list is a derived, looked-up or discarded value: no condition can
   * reach it, and it is never the source column of that name.
   */
  lineage: Record<string, ColumnOrigin[]>;
  /** The same for the rows aggregated into the current cells, reachable unless a cell column hides it. */
  folded: Record<string, ColumnOrigin[]>;
}

/** `scoped.clauses` keep only the grants the source can evaluate; a row must pass every clause. */
export type RlsPlan = { kind: "all" } | { kind: "none" } | { kind: "scoped"; clauses: OrgClause[] };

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

/** What one operator checker proves about its node. */
export interface NodeCheck {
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
  /** Window output column -> the flag computed beside it. */
  window_flags?: Record<string, WindowFlag>;
  /** Keys from `node`'s dynamic grouping parameter that its additivity proof relied on. */
  required_dimensions?: string[];
  /** Deterministic tie-break keys appended by `sort_limit` on cohort relations. */
  tie_breakers?: OrderSpec[];
  input_types: RelationType[];
}

export interface CheckedNode extends NodeCheck {
  /** The node as linked: `node` has its `dimensions` parameters spelled out, this one names them. */
  linked: GraphNode;
  /** Who the node's rows stand for and where their columns were read. */
  population: PopulationCohort[];
  /** Set on callee nodes inlined for a `call`; the call node itself aliases `alias_of`. */
  origin?: CallOrigin;
  alias_of?: string;
  callee?: CalledUnit;
}

interface TypedGraph {
  /** With its `primary_measure` filled in where the output has only one measure. */
  unit: AnalysisUnit;
  catalog: Catalog;
  viewer: ViewerContext;
  nodes: CheckedNode[];
  output: CheckedNode;
  /** Values bound so far; in a definition a parameter without a default has none. */
  params: Record<string, unknown>;
  param_defs: ParamDef[];
  /** Keys already supplied by the metric when a caller asks for additional groups. */
  fixed_dimensions: ReadonlySet<string>;
  /** Keys the caller had to supply through a dimensions parameter for additivity proofs. */
  required_dimensions: ReadonlySet<string>;
  output_columns: OutputColumn[];
  /** Exact `(source, column)` dependencies actually read by the reachable graph. */
  accessed_sources: Record<string, string[]>;
}

/** A unit found sound as it is written, before any run binds its parameters. It cannot execute. */
export interface DefinedGraph extends TypedGraph {
  phase: "definition";
  viewer: AnalysisViewer;
}

/** A unit with every parameter bound and its clock resolved: what the compiler and a run accept. */
export interface CheckedGraph extends TypedGraph {
  phase: "run";
  manifest: Publication;
  clock: { spec: ClockSpec; points: ClockPoint[]; vectorized: boolean; anchor_source?: string };
  effective_watermarks: Record<string, string>;
  /** Every k-anonymity threshold the graph enforces; a cached result is valid only under it. */
  suppression: SuppressionContract;
}

export interface CheckedDrillPlan
  extends Pick<CheckedGraph, "nodes" | "params" | "param_defs" | "clock" | "accessed_sources"> {
  agg: CheckedNode;
  pre: CheckedNode;
  measure_key: string;
  measure: MeasureSpec;
  row_filter?: Expr;
  readable_columns: string[];
  unique_entity: boolean;
}

export type DrillPlanResult = Checked<CheckedDrillPlan>;
type Checked<Graph> = { ok: true; checked: Graph } | { ok: false; diagnostics: KernelDiagnostic[] };
export type CheckResult = Checked<CheckedGraph>;
export type DefinitionResult = Checked<DefinedGraph>;

export interface CheckInput {
  unit: AnalysisUnit;
  /** Immutable physical schema: tables, grain, keys, types and frozen default predicates. */
  catalog: Catalog;
  /** Live governance the catalog is read under (defaults to the catalog's inline policy). */
  policy?: GovernancePolicy;
  registry: UnitResolver;
  viewer: ViewerContext;
  clock: ClockSpec;
  manifest: Publication;
  params?: Record<string, unknown>;
  /** Reject entity-layer outputs even without k-anonymity. */
  require_aggregated?: boolean;
}

/** Analysis run check input: structurally restricted to `AnalysisViewer`. */
export type AnalysisCheckInput = Omit<CheckInput, "viewer"> & { viewer: AnalysisViewer };

/** Controlled drilldown check input: structurally restricted to `DrilldownViewer`. */
export type DrilldownCheckInput = Omit<CheckInput, "viewer"> & { viewer: DrilldownViewer };

/** `clock` places reads that follow it, by default at the latest publication. */
export type DefinitionInput = Omit<AnalysisCheckInput, "clock" | "params"> &
  Partial<Pick<AnalysisCheckInput, "clock">>;
