export type Cell = string | number | null;

export type ColumnFormat =
  | "number"
  | "integer"
  | "decimal"
  | "percent"
  | "percentage_point"
  | "currency";

export type ShadingPaletteName = "traffic_lights" | "red_blue" | "viridis" | "magma";

type ShadingThresholds = {
  min?: number;
  mid?: number;
  max?: number;
};

export type TableShadingPreferences = {
  palette: string;
  flipped?: boolean;
  thresholds?: ShadingThresholds;
  values?: boolean;
};

export type ShadingScale = {
  min: number;
  mid: number;
  max: number;
};

export type TableShading = {
  palette: string;
  flipped: boolean;
  values: boolean;
  scales: Record<string, ShadingScale>;
};

type TableHeaderPart = {
  /** 用于表头合并的唯一键，避免同名不同成员被误合并。 */
  key: string;
  label: string;
};

export type TableColumn = {
  label: string;
  formatKey: string;
  format?: ColumnFormat;
  decimals?: number;
  numeric: boolean;
  headerPath: TableHeaderPart[];
} & ({ kind: "value"; drillable?: boolean } | { kind: "label" | "delta"; drillable?: never });

export type TableModel = {
  columns: TableColumn[];
  rows: Cell[][];
  /** 服务端重算的总体行，不参与排序、截断和明细下钻。 */
  summaryRows?: Cell[][];
  /** 与 rows 对齐的原始结果行索引，null 表示不可下钻。 */
  sourceRows?: (number | null)[][];
} & ({ layout?: undefined; shading?: TableShading } | { layout: "matrix"; shading: TableShading });

type AxisFormats = {
  x?: (ColumnFormat | null)[];
  y?: (ColumnFormat | null)[];
};

type AxisDecimals = {
  x?: (number | null)[];
  y?: (number | null)[];
};

type ShareAnnotation = { title?: string; values: (number | null)[] };

export type ChartLegendItem = {
  name: string;
  color: string;
  format: ColumnFormat;
  decimals?: number;
  values: (number | null)[];
  axis: 0 | 1;
  comparison?: {
    values: (number | null)[];
    format: ColumnFormat;
    decimals?: number;
  };
  share?: ShareAnnotation;
};

export type ChartRecordPoint = {
  row: number;
  column: string;
};

export type ChartModel = {
  categories: string[];
  /** 分类轴对应的维度标题，排名布局用作表头。 */
  categoryTitle?: string;
  legend: ChartLegendItem[];
  axes: AxisFormats;
  axis_decimals?: AxisDecimals;
  /** 饼图中心总计与排名总计行。 */
  total?: { value: number; format: ColumnFormat; decimals?: number };
  latest?: { index: number; label: string };
  pointer: "axis" | "item";
  records?: { points: (ChartRecordPoint | null)[][] };
};

type ViewChartForm = "line" | "bar" | "pie";

type ViewChartShape<Form extends ViewChartForm> = {
  form: Form;
  height: number;
  plot_gutter?: { left?: number };
  plot_inset?: { top?: number; right?: number; left?: number };
  layout?: "rank";
  scrollable?: boolean;
  option: Record<string, unknown>;
  model: ChartModel;
};

export type ViewChart<Form extends ViewChartForm = ViewChartForm> = Form extends ViewChartForm
  ? ViewChartShape<Form>
  : never;

type TotalBandComparison = {
  label: string;
  value: number | null;
  format: ColumnFormat;
  decimals?: number;
};

export type TotalBandMetric = {
  column: string;
  label: string;
  value: Cell;
  format: ColumnFormat;
  decimals?: number;
  /** 读数实际覆盖期间，from/to 同时作为明细下钻的时间坐标。 */
  period?: { label: string; from: string; to: string };
  comparisons: TotalBandComparison[];
};

export type TotalBand = {
  metrics: TotalBandMetric[];
};

export type ExportLink = {
  url: string;
  expires_at: string;
};

export type QueryNote = {
  member: string;
  title: string;
  text: string;
};

type OutputProvenance = {
  sources: readonly { title: string }[];
  join_keys?: readonly { id: string; title: string }[];
  formula: string;
};

type ObservationOccurrence = {
  id: string;
  date: string;
  title?: string;
};

export type ObservationPeriod = {
  columns?: readonly string[];
  requested?: { from: string; to: string };
  requested_date?: string;
  requested_id?: string;
  status: "observed" | "no_release" | "not_observed";
  occurrence?: ObservationOccurrence;
};

export type NoticeViewModel = {
  rows: readonly unknown[];
  truncated?: string;
  column_periods?: Record<string, unknown>;
  observations?: readonly ObservationPeriod[];
};

export type QueryNotesViewModel = {
  id: string;
  view_title?: string;
  provenance?: OutputProvenance;
  display_notes?: readonly QueryNote[];
};

export type SeriesDef = {
  key: string;
  name: string;
  column?: string;
  format: ColumnFormat;
  decimals?: number;
  axis: 0 | 1;
  share?: ShareAnnotation;
  mark?: "line" | "bar";
  color?: string;
  /** 对照期系列：压在主系列之下，不铺面积。 */
  baseline?: true;
  comparison?: { key: string; format: ColumnFormat; decimals?: number };
};

export type ChartRow = Record<string, Cell>;

export type ChartSourceRow = {
  row?: number;
  series?: Record<string, number>;
};

type PresentationBase = {
  table: TableModel;
  structure_title?: string;
};

export type PresentationBlock =
  | (PresentationBase & { type: "table" })
  | (PresentationBase & { type: "kpi"; totals: TotalBand })
  | (PresentationBase & { type: "line"; chart: ViewChart<"line"> })
  | (PresentationBase & { type: "bar"; chart: ViewChart<"bar"> })
  | (PresentationBase & { type: "pie"; chart: ViewChart<"pie"> });
