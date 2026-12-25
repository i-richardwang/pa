import type {
  AttributionPayload,
  BaselineComparison,
  CanonicalHybridUnit,
  CardHierarchy,
  CardMetricOption,
  ClockSpec,
  CrystalAgentHandoff,
  CrystalBoxPayload,
  CrystalDimensionOption,
  DimensionValues,
  KernelOrgDirectoryView,
  RankingConflict,
  Scalar,
  ScopedOrgScope,
  ViewFilter,
  ViewMetricRef,
  ViewPresentation,
  ViewSpec,
} from "@pa/kernel/protocol";

export type DrillHistoryEntry = {
  hierarchyId: string;
  fromColumn: string;
  toColumn: string;
  valueLabel: string;
  previousColumnFilters: readonly ViewFilter[];
  appliedFilter: ViewFilter;
};

/**
 * One presentation-layer visit to a card: pairs an immutable query result with the session's drill
 * path that reached it. Distinct visits to the same content-addressed `run_id` are distinct
 * `CardVisit` objects so navigation, request cancellation and drill-back share one identity.
 */
export interface CardVisit {
  readonly payload: CrystalBoxPayload;
  readonly drillPath: readonly DrillHistoryEntry[];
}

export function cardVisit(
  payload: CrystalBoxPayload,
  drillPath: readonly DrillHistoryEntry[] = [],
): CardVisit {
  return { payload, drillPath };
}

/**
 * One edit of the view behind a card. A host forwards it unchanged beside the card's `run_id` as
 * the `rerun_card` input, so every field means what it means there: an omitted field keeps the
 * card's own value, and an omitted `compare_to` keeps its comparison while `null` drops it.
 * `org_scope` replaces the view's whole organization scope; `null` clears it.
 */
export interface ViewEditPatch {
  clock?: ClockSpec;
  group_by?: string[];
  filters?: ViewFilter[];
  sort?: NonNullable<ViewSpec["sort"]>;
  limit?: number | null;
  compare_to?: "yoy" | "mom" | { filters: ViewFilter[] } | null;
  metrics?: ViewMetricRef[];
  /** Arguments of one metric: the one behind the column `measure`, or the card's only one. */
  params?: Record<string, unknown>;
  measure?: string;
  org_scope?: ScopedOrgScope[] | null;
}

export type CrystalDrillCell = { coordinates: Record<string, Scalar>; clockLabel?: string };

/** What the surface a card is shown on lends it. A capability the surface lacks is left out. */
export interface CardHost {
  /**
   * Show the new card, or keep this one and offer the reader the authorized ranking choices.
   * When `nextDrillPath` is supplied, the host calls it with the new payload once this specific
   * edit request succeeds to build the next `CardVisit`.
   */
  edit?: (
    patch: ViewEditPatch,
    choose?: (conflict: RankingConflict) => void,
    nextDrillPath?: (next: CrystalBoxPayload) => readonly DrillHistoryEntry[],
  ) => void;
  /** A host request for this card is in flight; the current result stays on screen. */
  busy?: boolean;
  feedback?: { error?: string | null; notice?: string | null; dismiss?: () => void };

  /** Columns the card may filter on and, when `groupable`, group by. */
  dimensions?: readonly CrystalDimensionOption[];
  /** Organization levels from coarse to fine; grouping by one can drill into the next. */
  orgHierarchy?: readonly string[];
  /** General drillable dimension hierarchies from coarse to fine. */
  hierarchies?: readonly CardHierarchy[];
  /** The card's sources take only membership filters. */
  membershipOnly?: boolean;
  /** Candidate values of one filterable column, limited to what the card's viewer may see. */
  listDimensionValues?: (column: string, signal: AbortSignal) => Promise<DimensionValues>;
  /** Organizations the viewer may narrow the card to. */
  orgDirectory?: KernelOrgDirectoryView;
  /** Metrics that can be added to the card. */
  availableMetrics?: readonly CardMetricOption[];

  exportCsv?: () => void;
  /** Writes text to the viewer's clipboard; resolves `false` when the surface refuses. */
  copyText?: (text: string) => Promise<boolean>;
  /** The metric behind one output measure, as this run used it, if the viewer may read it now. */
  metricRecipe?: (measure: string, signal: AbortSignal) => Promise<CanonicalHybridUnit>;
  /** Runs the certified baseline of a derived card. */
  compareBaseline?: (signal: AbortSignal) => Promise<BaselineComparison>;
  /** Breaks down one measure of the card, or the change it shows, by the available dimensions. */
  explain?: (input: { measure?: string }, signal: AbortSignal) => Promise<AttributionPayload>;
  handoff?: (context: CrystalAgentHandoff) => void;
  /**
   * Full screen owned by the surface, which then sizes the card; without `toggle` there is none.
   * Left out, the card expands itself over the page it is on.
   */
  fullscreen?: { active: boolean; toggle?: () => void };

  /** Real-name records behind one cell: the web console alone lends this. */
  drilldown?: (cell: CrystalDrillCell) => void;
  /** `presentation` is what the reader chose to see; without a choice the view keeps its own. */
  saveView?: (presentation?: ViewPresentation) => void;
  pinToBoard?: (presentation?: ViewPresentation) => void;
  /** Publishes the card's metric as an official one. */
  certify?: () => void;
}
