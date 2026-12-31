import type {
  AttributionPayload,
  BaselineComparison,
  CardHierarchy,
  CardMetricOption,
  ClockSpec,
  CrystalBoxPayload,
  CrystalDimensionOption,
  DimensionValues,
  KernelOrgDirectoryView,
  MetricDefinitionDoc,
  RecordKind,
  PlotLayer,
  PlotSpec,
  RankingConflict,
  RecordCell,
  RecordPosition,
  ResultProfile,
  ScopedOrgScope,
  ViewFilter,
  ViewMetricRef,
  ViewPresentation,
  ViewSpec,
} from "@pa/kernel/protocol";

export function recordLabel(kind: RecordKind | undefined) {
  return kind ? { denominator: "分母记录", people: "人员名单", records: "构成记录" }[kind] : "明细";
}

/** Older card hosts supply the authored recipe alone. */
export type CardDefinition = Pick<MetricDefinitionDoc, "recipe"> &
  Partial<Pick<MetricDefinitionDoc, "sql">>;

export interface SaveOption {
  id: string;
  label: string;
  description?: string;
  presentation: ViewPresentation;
}

export type NonEmptySaveOptions = readonly [SaveOption, ...SaveOption[]];

/**
 * Explicit save projection over a card's current reading state for a concrete save target.
 * Guarantees every submittable option is structurally valid for replay; when
 * `kind === "choose"`, `options[0]` is always the authoritative default choice.
 */
export type SavePlan =
  | { readonly kind: "inherit" }
  | { readonly kind: "replace"; readonly presentation: ViewPresentation }
  | {
      readonly kind: "choose";
      readonly reason: string;
      readonly options: NonEmptySaveOptions;
    };

/** Whether a save targets the exact source run (snapshot) or rebinds to a single/multi-clock target. */
export type SaveTarget = { kind: "source" } | { kind: "rebind"; clock: "single" | "multi" };

/** Single-sided chart plot (never carries comparison-only `rank(delta)`). */
export type CurrentPlot =
  | Exclude<PlotSpec, { kind: "rank" }>
  | { readonly kind: "rank"; readonly measure: string; readonly value?: "current" };

/**
 * Closed 6-variant algebraic sum type representing the exact interpreted presentation request
 * handed to the save planner. Carries zero raw rows, hidden multi-layer session memory, or
 * contradictory boolean combinations.
 */
export type SaveRequest =
  | { readonly kind: "auto" }
  | { readonly kind: "surface"; readonly mode: "table" | "kpi" }
  | { readonly kind: "bare"; readonly expansion: CurrentPlot | null }
  | { readonly kind: "plot"; readonly plot: CurrentPlot; readonly focus?: string }
  | {
      readonly kind: "delta";
      readonly measure: string;
      readonly series?: PlotLayer;
      readonly autoDelta: boolean;
    }
  | { readonly kind: "broken"; readonly reason: "focus_lost" | "form_incompatible" };

/**
 * Immutable snapshot of the interpreted saveable presentation state captured when Save / Pin is clicked.
 */
export interface SaveSource {
  readonly businessComparison?: boolean;
  readonly sourceProfile: ResultProfile;
  readonly baseline?: ViewPresentation;
  readonly untouched: boolean;
  readonly request: SaveRequest;
}

export type DrillHistoryEntry =
  | {
      kind: "filter";
      valueLabel: string;
      appliedFilter: ViewFilter;
    }
  | {
      kind?: "hierarchy";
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
  require_same_org_scope?: true;
  clock?: ClockSpec;
  group_by?: string[];
  filters?: ViewFilter[];
  sort?: NonNullable<ViewSpec["sort"]>;
  limit?: number | null;
  compare_to?: ViewSpec["compare_to"] | null;
  metrics?: ViewMetricRef[];
  /** Arguments of one metric: the one behind the column `measure`, or the card's only one. */
  params?: Record<string, unknown>;
  measure?: string;
  org_scope?: ScopedOrgScope[] | null;
}

export type CrystalDrillCell = RecordPosition;

export type AttributionFocus = { run_id: string; measure: string; dimension?: string };
export type AttributionRequest = { measure?: string; dimensions?: string[] };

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
  /** Description of an edit in progress, based on its submitted parameters. */
  busyLabel?: string;
  /** The previous result remains readable during a navigation. */
  opening?: boolean;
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

  /** Full definition for one measure with the arguments of this run. */
  metricRecipe?: (measure: string, signal: AbortSignal) => Promise<CardDefinition>;
  exportCsv?: () => void;
  /** Writes text to the viewer's clipboard; resolves `false` when the surface refuses. */
  copyText?: (text: string) => Promise<boolean>;
  /** Runs the certified baseline of a derived card. */
  compareBaseline?: (signal: AbortSignal) => Promise<BaselineComparison>;
  /** Breaks down one measure of the card, or the change it shows, by the available dimensions. */
  explain?: (input: AttributionRequest, signal: AbortSignal) => Promise<AttributionPayload>;
  /** Reports the breakdown currently visible, or null on returning to its main result. */
  onAttributionChange?: (value: AttributionFocus | null) => void;
  /**
   * Full screen owned by the surface, which then sizes the card; without `toggle` there is none.
   * Left out, the card expands itself over the page it is on.
   */
  fullscreen?: { active: boolean; toggle?: () => void };
  /** Pause the surrounding workspace while the card previews in place, then release it on close. */
  isolatePreview?: (surface: HTMLElement) => (() => void) | undefined;

  /** Real-name records behind one cell: the web console alone lends this. */
  drilldown?: (cell: CrystalDrillCell) => void;
  /** Open the same cell in the console without delivering records to this host. */
  openRecordsLink?: (cell: RecordPosition | RecordCell) => void;
  /** Single immutable save source passed to Save View / Pin to Board dialogs. */
  saveView?: (source: SaveSource) => void;
  pinToBoard?: (source: SaveSource) => void;
  /** Extracts the card's single run-local metric into a personal metric. */
  saveMetric?: () => void;
  /** Publishes the card's metric as an official one. */
  certify?: () => void;
}

export type ReadingCardHost = Pick<
  CardHost,
  "metricRecipe" | "copyText" | "exportCsv" | "drilldown" | "fullscreen" | "isolatePreview"
> & {
  onExplore?: () => void;
};
