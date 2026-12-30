import {
  IdentSchema,
  TrustBadgeSchema as trustBadge,
  type TrustBadge,
  ScalarSchema as scalar,
  ScalarTypeSchema,
  QuantityKindSchema as quantityKind,
  ValueUnitSchema,
  type ValueUnit,
  TRUST_BADGE_LABEL,
} from "./schema_primitives.ts";
import { PRODUCT_NAME } from "./product.ts";
import { versionLabel, ViewSpecSchema, type ViewSpec } from "./view_spec.ts";
import { z } from "zod";
import { MetricChangeSchema, type DefinitionDiff, type MetricChange } from "./diff.ts";
import {
  DefinitionSchema,
  degenerateTerms,
  formulaRoot,
  ObservationExclusionSchema,
  RunFactsSchema,
  type Definition,
  type MetricUse,
  type RunFacts,
} from "./reading.ts";
import { ClockSpecSchema, type ClockSpec } from "./clock.ts";
import {
  type KernelOrgDirectoryView,
  KernelOrgDirectoryViewSchema,
  type OrgScopeSource,
  OrgScopeSourceSchema,
} from "./org.ts";
import {
  own,
  RecordKindSchema,
  type ExecutionMeta,
  type KernelRow,
  type OutputColumn,
  type PrivacyTier,
  type ScalarType,
  type SourceRole,
} from "./types.ts";

export interface CrystalBoxPayload {
  /** Recomputed for the viewer on every read, never part of stored values. */
  controls?: CardContext;
  view_spec: ViewSpec;
  /** Only departments selected by this view and visible in the reader's live directory. */
  department_labels?: Record<string, string>;
  /** The column that answers for a card of a single metric. */
  primary_measure?: string;
  run_id: string;
  trust_badge: TrustBadge;
  title: string;
  description?: string;
  clock: ClockSpec;
  publication_version: string;
  /** Set when opening or replaying an older publication, independent of record permissions. */
  stale?: true;
  effective_watermarks: Record<string, string>;
  columns: OutputColumn[];
  rows: KernelRow[];
  /**
   * Benchmark of the same query without optional groups. Under k-anonymity it accompanies only a
   * result that shows every cell, which rules out differencing it against these rows but not
   * against other queries.
   */
  overall_row?: KernelRow;
  meta: ExecutionMeta;
  /** One use per measure column, kept under the column's key; `columnDefinition` reads one. */
  reading: Definition;
  run_facts: RunFacts;
  /** Each derived metric shown against its official parent. */
  diffs?: MetricChange[];
  comparison?: QueryComparison;
}

export function recordKind(drill: OutputColumn["drilldown"], row?: RecordPosition["row"]) {
  return row === "overall" ? drill?.overall : drill?.kind;
}

/** Figures locate a cell. Only a bound answer can be reopened or read. */
const RecordPositionSchema = z.strictObject({
  measure: IdentSchema,
  row: z.union([z.int().nonnegative(), z.literal("overall")]),
});
export type RecordPosition = z.infer<typeof RecordPositionSchema>;
export const RecordCellSchema = RecordPositionSchema.extend({ kind: RecordKindSchema });
export type RecordCell = z.infer<typeof RecordCellSchema>;
export const RecordCellsSchema = RecordCellSchema.array().min(1);

export function recordCellKey(cell: RecordCell) {
  return `${cell.measure}:${cell.row}:${cell.kind}`;
}

export function uniqueRecordCells(cells: RecordCell[]) {
  return [...new Map(cells.map((cell) => [recordCellKey(cell), cell])).values()];
}

/** A click on an answered figure returns to that answer, even if its grant has changed. */
export function recordTarget(
  payload: CrystalBoxPayload,
  { measure, row }: RecordPosition,
  answers?: RecordCell[],
): RecordCell | undefined {
  const kind = recordKind(columnDrilldown(payload, measure), row);
  if (!kind || recordBlockReason(payload, measure, row)) return;
  const matches = answers?.filter((c) => c.measure === measure && c.row === row);
  return matches?.find((c) => c.kind === kind) ?? matches?.[0] ?? { measure, row, kind };
}

export function columnDrilldown(payload: CrystalBoxPayload, key: string) {
  return payload.columns.find((c) => c.role === "measure" && c.key === key)?.drilldown;
}

type RecordBlock = OutputColumn["records_unavailable"] | "suppressed" | "empty";

function cellBlock(
  row: KernelRow | undefined,
  column: OutputColumn,
  overall: boolean,
): RecordBlock {
  if (!row) return "empty";
  const cell = own(row, column.key);
  if (cell?.suppressed || row.__clock_label?.suppressed) return "suppressed";
  if (cell?.value == null) return "empty";
  const drill = column.drilldown;
  if (!drill) return column.records_unavailable ?? "unsupported";
  if (overall) return drill.overall ? undefined : "unsupported";
  for (const name of drill.dimensions) {
    const group = own(row, name);
    if (!group) return "unsupported";
    if (group.suppressed) return "suppressed";
  }
}

function columnBlock(payload: CrystalBoxPayload, column: OutputColumn): RecordBlock {
  let reason: RecordBlock = "empty";
  if (payload.overall_row && (!column.drilldown || column.drilldown.overall)) {
    reason = cellBlock(payload.overall_row, column, true);
    if (!reason) return;
  }
  for (const row of payload.rows) {
    const blocked = cellBlock(row, column, false);
    if (!blocked) return;
    if (blocked !== "empty" && (reason === "empty" || reason === "suppressed")) reason = blocked;
  }
  return reason;
}

/** The same decision drives a link, an individual figure and the summary delivered to the model. */
export function recordBlockReason(
  payload: CrystalBoxPayload,
  measure: string,
  row?: number | "overall",
): RecordBlock {
  const column = payload.columns.find((c) => c.role === "measure" && c.key === measure);
  if (!column) return "unsupported";
  if (row === undefined) return columnBlock(payload, column);
  if (row === "overall") return cellBlock(payload.overall_row, column, true);
  if (!Number.isSafeInteger(row) || row < 0) return "empty";
  return cellBlock(payload.rows[row], column, false);
}

export const RECORD_MISMATCH = "当前可查的记录类型与原请求不符，请重新选择指标或核对权限。";

/** Reopening a requested list may no longer yield the same kind under today's grants. */
export function recordAnswerBlock(payload: CrystalBoxPayload, cell: RecordCell) {
  const blocked = recordBlockReason(payload, cell.measure, cell.row);
  if (blocked) return blocked;
  const drill = columnDrilldown(payload, cell.measure);
  if (recordKind(drill, cell.row) !== cell.kind) return "mismatch" as const;
}

export function drillableCell(
  payload: CrystalBoxPayload,
  measure: string,
  row: number | "overall",
): boolean {
  return row !== undefined && !recordBlockReason(payload, measure, row);
}

export function hasDrilldown(payload: CrystalBoxPayload, measure?: string): boolean {
  return payload.columns.some(
    (column) =>
      column.role === "measure" &&
      column.drilldown &&
      (measure === undefined || column.key === measure) &&
      !columnBlock(payload, column),
  );
}

export function consoleRunUrl(baseUrl: string, runId: string, cells?: RecordCell[]): string {
  const url = `${baseUrl}/explore?run=${encodeURIComponent(runId)}`;
  if (!cells?.length) return url;
  return `${url}&records=${encodeURIComponent(JSON.stringify(cells))}`;
}

export function consoleAttributionUrl(baseUrl: string, runId: string, dimension?: string) {
  return (
    consoleRunUrl(baseUrl, runId) + (dimension ? `&dimension=${encodeURIComponent(dimension)}` : "")
  );
}

/** The PA server supplies a canonical run address in private host context. */
export function parseConsoleRunUrl(consoleUrl: string, runId: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(consoleUrl);
  } catch {
    return;
  }
  if (
    (url.protocol === "https:" || url.protocol === "http:") &&
    consoleUrl === consoleRunUrl(url.origin, runId)
  )
    return url;
}

/** A cell locator carries no grant or row values. */
export function recordLink(
  consoleUrl: string,
  payload: CrystalBoxPayload,
  cell: RecordCell,
): string | undefined {
  const url = parseConsoleRunUrl(consoleUrl, payload.run_id);
  if (!url || recordAnswerBlock(payload, cell)) return;
  const { measure, row, kind } = cell;
  return consoleRunUrl(url.origin, payload.run_id, [{ measure, row, kind }]);
}

/** A derived run re-run against its certified parent under the same clock and shared params. */
export interface BaselineComparison {
  derived_run_id: string;
  baseline_run_id: string;
  parent: { id: string; version: string; title: string };
  baseline: CrystalBoxPayload;
  comparison: QueryComparison;
}

export const CSV_MIME_TYPE = "text/csv; charset=utf-8";

export function comparisonPair(comparison: Pick<QueryComparison, "measure_pairs">, key: string) {
  return comparison.measure_pairs.find(({ current }) => current.key === key);
}

/** Charts mark affected values. A result note also explains selection. A run contains both and unscoped facts. */
export function observationExclusions(
  {
    run_facts,
    comparison,
  }: Pick<CrystalBoxPayload, "run_facts"> & {
    comparison?: Pick<QueryComparison, "measure_pairs" | "reference_exclusions">;
  },
  measure?: string,
  side: "current" | "reference" = "current",
  scope?: "value" | "result",
) {
  const gates =
    side === "reference"
      ? (comparison?.reference_exclusions ?? [])
      : run_facts.gates.filter((gate) => gate.kind === "censored");
  if (measure === undefined) {
    if (!scope) return gates;
    return gates.filter(
      (gate) => gate.columns.length || (scope === "result" && gate.selection?.length),
    );
  }
  const key =
    side === "current" ? measure : comparison && comparisonPair(comparison, measure)?.reference.key;
  if (key === undefined) return [];
  return gates.filter(
    (gate) => gate.columns.includes(key) || (scope === "result" && gate.selection?.includes(key)),
  );
}

/** The calls of metrics behind a card, each by the first of the columns it yields. */
export const cardCalls = ({ reading }: Pick<CrystalBoxPayload, "reading">): MetricUse[] =>
  Object.values(reading.uses).filter((use) => use.key === use.site.step);

/** What one measure column of a card computes: the metric behind it, read by itself. */
export interface ColumnDefinition
  extends Pick<
    MetricUse,
    | "reading"
    | "unit_id"
    | "version"
    | "local"
    | "title"
    | "status"
    | "measure_key"
    | "bound_args"
    | "grouping"
  > {
  /** How the metric departs from its official parent, all its measures included. */
  diff?: DefinitionDiff;
}

export function columnDefinition(
  { reading: view, diffs }: Pick<CrystalBoxPayload, "reading" | "diffs">,
  key: string,
): ColumnDefinition | undefined {
  const use = own(view.uses, key);
  if (!use) return undefined;
  const { reading, unit_id, version, local, title, status, measure_key, bound_args, site } = use;
  const diff = diffs?.find(({ use_id }) => use_id === site.step)?.diff;
  return {
    reading,
    unit_id,
    version,
    ...(local && { local }),
    title,
    status,
    measure_key,
    bound_args,
    ...(use.grouping && { grouping: use.grouping }),
    ...(diff && { diff }),
  };
}

/** The view formula is a reference; compare operands inside each projected metric. */
export function degenerateMeasures({ reading }: Pick<CrystalBoxPayload, "reading">) {
  return reading.measures.flatMap(({ key, title, formula }) => {
    const root = formulaRoot(reading, formula);
    const terms = degenerateTerms(root);
    return terms
      .filter(({ term }, i) => terms.findIndex((t) => t.term.op === term.op) === i)
      .map(({ term, reason }) => ({
        measure: key,
        title,
        reason,
        operation: term.op,
        whole_measure: term === root,
      }));
  });
}

/** Conditions of the authorized view, shared by the model's query, inspection and handoff. */
export function agentScope(
  payload: Pick<
    CrystalBoxPayload,
    "view_spec" | "clock" | "columns" | "department_labels" | "reading"
  >,
) {
  const { view_spec, clock, department_labels } = payload;
  const { description, filters, org_scope, sort, limit, compare_to } = view_spec;
  const degenerate_terms = degenerateMeasures(payload);
  const editableGrouping = regroupable(payload);
  const required = editableGrouping ? requiredGroupBy(payload) : [];
  return {
    group_by: activeGroupBy(payload),
    ...(!editableGrouping && { fixed_group_by: true as const }),
    ...(degenerate_terms.length && { degenerate_terms }),
    ...(required.length && { required_group_by: required }),
    clock,
    ...(description && { description }),
    ...(filters?.length ? { filters } : {}),
    ...(org_scope && { org_scope }),
    ...(compare_to && { compare_to }),
    ...(department_labels && { department_labels }),
    ...(sort?.length ? { sort } : {}),
    ...(limit !== undefined && { limit }),
  };
}

/** Compact structural handle of a card, handed to an agent for structural edits; never rows. */
export interface CrystalAgentHandoff extends ReturnType<typeof agentScope> {
  run_id: string;
  title: string;
  trust_badge: TrustBadge;
  /** Each metric as the card calls it; `measure` is a column it yields. */
  metrics: {
    measure: string;
    title: string;
    unit_id: string;
    version: string;
    local?: true;
    params: Record<string, unknown>;
  }[];
}

export function agentHandoff(payload: CrystalBoxPayload): CrystalAgentHandoff {
  const { run_id, title, trust_badge } = payload;
  return {
    run_id,
    title,
    trust_badge,
    ...agentScope(payload),
    metrics: cardCalls(payload).map(({ key, title, unit_id, version, local, bound_args }) => ({
      measure: key,
      title,
      unit_id,
      version,
      ...(local && { local }),
      params: Object.fromEntries(
        Object.entries(bound_args).map(([name, { value }]) => [name, value]),
      ),
    })),
  };
}

/** Follow-up prompt carrying only the card's structural handle, never result rows. */
export function agentHandoffPrompt(handoff: CrystalAgentHandoff): string {
  const {
    title,
    trust_badge,
    run_id,
    metrics,
    group_by,
    fixed_group_by,
    required_group_by,
    clock,
    compare_to,
    org_scope,
    department_labels,
    description,
    filters,
    sort,
    limit,
  } = handoff;
  return [
    `请基于这张 ${PRODUCT_NAME} 分析卡片继续调整分析结构：`,
    `- 卡片：「${title}」（${TRUST_BADGE_LABEL[trust_badge]}）`,
    `- run_id：${run_id}`,
    ...(handoff.degenerate_terms ?? []).map(({ title, reason }) => `- 「${title}」${reason}`),
    ...metrics.map((metric) => {
      const { measure, params } = metric;
      const bound = Object.keys(params).length ? `，参数 ${JSON.stringify(params)}` : "";
      return `- 指标：「${metric.title}」（${metric.unit_id} ${versionLabel(metric)}，列 ${measure}${bound}）`;
    }),
    `- 分组 group_by：${JSON.stringify(group_by)}`,
    ...(fixed_group_by
      ? ["- 分组限制：当前指标使用固定分组（fixed_group_by），不可更改或取消分组"]
      : required_group_by?.length
        ? [
            `- 必要分组 required_group_by：${JSON.stringify(required_group_by)}（重设 group_by 时须保留）`,
          ]
        : []),
    `- 观察时钟：${JSON.stringify(clock)}`,
    ...(compare_to ? [`- 业务对照 compare_to ${JSON.stringify(compare_to)}`] : []),
    ...(org_scope ? [`- 组织范围 org_scope：${JSON.stringify(org_scope)}`] : []),
    ...(department_labels && Object.keys(department_labels).length
      ? [`- 部门名称：${JSON.stringify(department_labels)}`]
      : []),
    ...(filters ? [`- 筛选 filters：${JSON.stringify(filters)}`] : []),
    ...(sort ? [`- 排序 sort：${JSON.stringify(sort)}`] : []),
    ...(limit !== undefined ? [`- 取前 ${limit} 项（limit）`] : []),
    ...(description ? [`- 视图说明：${JSON.stringify(description)}`] : []),
    "切片、分组、趋势或对比请用 query，从上述 run_id 继续。若需改变指标计算结构，请先用 catalog 的 inspect 传入 run_id 与 measure 取得该列指标的配方，再在 query 的 metrics 中以 inline（完整步骤）或 aggregate（单源简写）提交；需要命名留存时，先用 define_metric 定义指标，再用 query 运行。若我尚未说明具体调整，请先向我确认。",
  ].join("\n");
}

export interface CsvExportResult {
  run_id: string;
  filename: string;
  mime_type: typeof CSV_MIME_TYPE;
  content: string;
  row_count: number;
}

const stringRecord = z.record(z.string(), z.string());
const OutputColumnSchema: z.ZodType<OutputColumn> = z
  .strictObject({
    key: z.string(),
    title: z.string(),
    scalar: ScalarTypeSchema,
    role: z.enum(["clock", "dimension", "measure"]),
    quantity: quantityKind.optional(),
    value_unit: ValueUnitSchema.optional(),
    ordered_values: z.array(z.string().min(1)).min(1).optional(),
    suppressible: z.boolean(),
    attribution: z
      .strictObject({
        kind: z.enum(["additive", "additive_signed", "weighted_ratio"]),
        default_dimension: z.string().min(1),
      })
      .optional(),
    record_basis: RecordKindSchema.optional(),
    records_unavailable: z.enum(["permission", "stale", "unsupported"]).optional(),
    drilldown: z
      .strictObject({
        kind: RecordKindSchema,
        dimensions: z.array(z.string()),
        overall: RecordKindSchema.optional(),
      })
      .optional(),
  })
  .refine(
    (c) =>
      (!c.drilldown && !c.records_unavailable) ||
      (c.role === "measure" && !(c.drilldown && c.records_unavailable)),
  )
  .refine((c) => !c.value_unit || c.scalar === "number", "value_unit 只能用于数值列");

const KernelRowSchema: z.ZodType<KernelRow> = z.record(
  z.string(),
  z.strictObject({ value: scalar, suppressed: z.literal(true).optional() }),
);

const ExecutionMetaSchema: z.ZodType<ExecutionMeta> = z.strictObject({
  vintage: z.string(),
  clock_points: z.array(z.string()),
  effective_watermarks: stringRecord,
  suppressed_cell_count: z.number().int().min(0),
});

const ComparedMeasureSchema = z.strictObject({ key: z.string().min(1), title: z.string() });

const QueryComparisonDeltaSchema = z.strictObject({
  key_values: z.record(z.string(), scalar),
  measure_key: z.string().min(1),
  measure_title: z.string(),
  quantity: quantityKind.optional(),
  value_unit: ValueUnitSchema.optional(),
  diff: z.number(),
  pct_change: z.number().nullable(),
  clock_label: z.string().optional(),
  reference_clock_label: z.string().optional(),
  current_value: z.number(),
  reference_value: z.number(),
});
export type QueryComparisonDelta = z.infer<typeof QueryComparisonDeltaSchema>;
export const QueryComparisonSchema = z.strictObject({
  kind: z.enum(["yoy", "mom", "baseline", "latest", "run", "peer"]),
  current_label: z.string(),
  reference_label: z.string(),
  /** All differences named by the side labels are already visible in the paired columns. */
  labels_by_measure: z.literal(true).optional(),
  comparable: z.boolean(),
  /** Set only when the two sides cannot be compared structurally (shape, dimensions, pairing, units, or failed reference). */
  structurally_incompatible: z.literal(true).optional(),
  note: z.string().optional(),
  formula: z.literal("current - reference"),
  /** Left out when the reference could not run; `note` says why. */
  reference_run_id: z.string().min(1).optional(),
  reference_clock: ClockSpecSchema.optional(),
  point_pairs: z
    .array(z.strictObject({ current_label: z.string(), reference_label: z.string() }))
    .optional(),
  /** Only admitted, paired values, indexed by current row. Unmatched groups retain their keys. */
  reference_rows: z.array(KernelRowSchema.nullable()).optional(),
  reference_only: z.array(KernelRowSchema).optional(),
  reference_overall: KernelRowSchema.optional(),
  reference_row_count: z.number().int().nonnegative(),
  /** Each side names its own columns, even when no row can contribute a difference. */
  measure_pairs: z.array(
    z.strictObject({
      current: ComparedMeasureSchema,
      reference: ComparedMeasureSchema,
    }),
  ),
  unpaired_measures: z
    .strictObject({ current: z.array(z.string()), reference: z.array(z.string()) })
    .optional(),
  /** The reference's own observation dates and column keys. */
  reference_exclusions: z.array(ObservationExclusionSchema).optional(),
  reference_publication_version: z.string().min(1).optional(),
  diffs: z.array(MetricChangeSchema).optional(),
  deltas: z.array(QueryComparisonDeltaSchema),
  overall_delta: z.array(QueryComparisonDeltaSchema).optional(),
  suppressed_delta_count: z.number().int().nonnegative(),
  /** Aligned rows only one side holds; left out where a top-N limit may have cut the other side. */
  unmatched_current_count: z.number().int().positive().optional(),
  unmatched_reference_count: z.number().int().positive().optional(),
  /** Rows without a partner where the other side reached its query limit. */
  unmatched_limited_count: z.number().int().positive().optional(),
  /** Rows of both sides under a group key that is not unique on one of them. */
  ambiguous_key_count: z.number().int().positive().optional(),
  /** Values of matched rows without a number on both sides. */
  unpaired_value_count: z.number().int().positive().optional(),
  /** The `compare_to` slice of a `peer` comparison, kept so an edited card can be compared again. */
  slice: z.record(z.string(), z.unknown()).optional(),
});
export type QueryComparison = z.infer<typeof QueryComparisonSchema>;
/** A comparison whose reference ran, the only kind that is recorded. */
export type AlignedComparison = QueryComparison &
  Required<Pick<QueryComparison, "reference_run_id" | "reference_clock">>;
export type QueryComparisonKind = QueryComparison["kind"];

export interface CardHierarchy {
  id: string;
  title: string;
  levels: readonly string[];
  level_tiers?: Readonly<Record<string, string>>;
  /** True when one or more coarser levels declared before `levels[0]` were trimmed out. */
  trimmed_coarser?: boolean;
}

export const CardHierarchySchema: z.ZodType<CardHierarchy> = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  levels: z.array(z.string().min(1)).min(2),
  level_tiers: z.record(z.string().min(1), z.string().min(1)).optional(),
  trimmed_coarser: z.boolean().optional(),
});

const CardContextSchema = z.strictObject({
  org_sources: z.array(OrgScopeSourceSchema).optional(),
  dimensions: z.array(
    z.strictObject({
      key: z.string(),
      title: z.string(),
      scalar: ScalarTypeSchema,
      value_unit: ValueUnitSchema.optional(),
      groupable: z.boolean(),
      ordered_values: z.array(z.string()).optional(),
    }),
  ),
  org_hierarchy: z.array(z.string()),
  hierarchies: z.array(CardHierarchySchema).optional(),
  membership_only: z.boolean(),
});

/** Contract for the Crystal-Box card payload crossing the MCP App / widget boundary. */
export const CrystalBoxPayloadSchema: z.ZodType<CrystalBoxPayload> = z.strictObject({
  controls: CardContextSchema.optional(),
  view_spec: ViewSpecSchema,
  department_labels: z.record(z.string(), z.string()).optional(),
  primary_measure: z.string().min(1).optional(),
  run_id: z.string().min(1),
  trust_badge: trustBadge,
  title: z.string(),
  description: z.string().optional(),
  clock: ClockSpecSchema,
  publication_version: z.string().min(1),
  stale: z.literal(true).optional(),
  effective_watermarks: stringRecord,
  columns: z.array(OutputColumnSchema),
  rows: z.array(KernelRowSchema),
  overall_row: KernelRowSchema.optional(),
  meta: ExecutionMetaSchema,
  reading: DefinitionSchema,
  run_facts: RunFactsSchema,
  diffs: z.array(MetricChangeSchema).optional(),
  comparison: QueryComparisonSchema.optional(),
});

export const BaselineComparisonSchema: z.ZodType<BaselineComparison> = z.strictObject({
  derived_run_id: z.string().min(1),
  baseline_run_id: z.string().min(1),
  parent: z.strictObject({ id: z.string().min(1), version: z.string().min(1), title: z.string() }),
  baseline: CrystalBoxPayloadSchema,
  comparison: QueryComparisonSchema,
});

/** Candidate filter values of one column of a card; `truncated` when it holds more than listed. */
export const DimensionValuesSchema = z.strictObject({
  column: z.string(),
  values: z.array(scalar),
  truncated: z.boolean(),
});
export type DimensionValues = z.infer<typeof DimensionValuesSchema>;

export const CsvExportResultSchema: z.ZodType<CsvExportResult> = z.strictObject({
  run_id: z.string().min(1),
  filename: z.string().min(1),
  mime_type: z.literal(CSV_MIME_TYPE),
  content: z.string(),
  row_count: z.number().int().min(0),
});

/** Most candidate values a column lists. */
export const MAX_DIMENSION_CANDIDATES = 100;

/** A column of a card's sources that the card may filter on and, when `groupable`, group by. */
export interface CrystalDimensionOption {
  key: string;
  title: string;
  scalar: ScalarType;
  value_unit?: ValueUnit;
  groupable: boolean;
  ordered_values?: readonly string[];
}

/** A column of a source, as far as a card's query controls depend on it. */
export interface CardSourceColumn {
  name: string;
  title: string;
  scalar: ScalarType;
  value_unit?: ValueUnit;
  hidden?: boolean;
  groupable?: boolean;
  display_order?: number;
  ordered_values?: readonly string[];
  identity?: string;
}

/** A source a card reads, as far as its query controls depend on it. */
export interface CardSourceMeta {
  id: string;
  role: SourceRole;
  privacy_tier: PrivacyTier;
  time_column: string;
  org_hierarchy?: readonly string[];
  safe_slice_dimensions?: readonly string[];
  columns: readonly CardSourceColumn[];
}

/** What a card's query controls may offer, derived from the sources its viewer can read. */
export interface CardContext {
  org_sources?: OrgScopeSource[];
  dimensions: CrystalDimensionOption[];
  /** Organization levels from coarse to fine; grouping by one can drill into the next. */
  org_hierarchy: readonly string[];
  /** General drillable dimension hierarchies whose remaining groupable levels have at least two steps. */
  hierarchies?: readonly CardHierarchy[];
  /** Strict-anonymous sources take only membership filters on their safe slice dimensions. */
  membership_only: boolean;
}

/** A metric the viewer may add. */
const CardMetricOptionSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  primary_measure: z.string().min(1).optional(),
});
export type CardMetricOption = z.infer<typeof CardMetricOptionSchema>;

/** The control context an MCP card host receives beside the card it shows. */
export interface CardHostContext extends CardContext {
  console_url?: string;
  org_directory: KernelOrgDirectoryView;
  available_metrics: CardMetricOption[];
}

export const CardHostContextSchema: z.ZodType<CardHostContext> = CardContextSchema.extend({
  console_url: z.string().optional(),
  org_directory: KernelOrgDirectoryViewSchema,
  available_metrics: z.array(CardMetricOptionSchema),
});

/** A selected grouping takes precedence over extra labels. A fixed one is the output grain. */
export function activeGroupBy({
  view_spec,
  columns,
}: Pick<CrystalBoxPayload, "view_spec" | "columns">): string[] {
  return view_spec.group_by
    ? [...view_spec.group_by]
    : columns.filter((c) => c.role === "dimension").map((c) => c.key);
}

/** A key shared with a fixed grain or required by an additivity proof cannot be dropped. */
export function requiredGroupBy(
  payload: Pick<CrystalBoxPayload, "reading" | "view_spec">,
): string[] {
  const calls = cardCalls(payload);
  return (payload.view_spec.group_by ?? []).filter((key) =>
    calls.some(
      ({ grouping }) => !grouping?.value?.includes(key) || grouping.required?.includes(key),
    ),
  );
}

export function regroupable(payload: Pick<CrystalBoxPayload, "reading">): boolean {
  const calls = cardCalls(payload);
  return calls.length > 0 && calls.every((call) => !!call.grouping);
}

/**
 * Splits a card's grouping between axes it cannot drop (`fixed`, including required alignment and
 * additivity keys in `required`) and axes the viewer actually appended (`extra`).
 */
export function cardGrouping(
  payload: Pick<CrystalBoxPayload, "view_spec" | "columns" | "reading">,
) {
  const required = requiredGroupBy(payload);
  const extra = (payload.view_spec.group_by ?? []).filter((key) => !required.includes(key));
  const outputDims = payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
  const fixed = [...new Set([...required, ...outputDims.filter((key) => !extra.includes(key))])];
  return {
    required,
    fixed,
    extra,
    axes: [...fixed, ...extra],
  };
}
