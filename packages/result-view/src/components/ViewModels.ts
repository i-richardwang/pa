export type Cell = string | number | null;

export type ColumnFormat =
  | "number"
  | "integer"
  | "decimal"
  | "percent"
  | "percentage_point"
  | "currency";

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
  /** 饼图中心总计与排名总计/整体基准行。 */
  total?: { value: number; format: ColumnFormat; decimals?: number; label?: string };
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
