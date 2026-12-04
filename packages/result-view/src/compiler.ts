import {
  assignChannels,
  roundHalfUp,
  type ColumnMetadata,
  type QueryResult,
  type ResultRow,
  type Period,
  type Bucket,
  type PresentationIntent,
  type VisualPreferences,
} from "@pa/semantic";
import { CHART_SERIES } from "./design_tokens.ts";

export type Presentation = PresentationIntent & { preferences?: VisualPreferences };
export type DrillCell = {
  column: string;
  metric?: string;
  cell_coordinates: ResultRow;
  bucket_idx: number;
  summary?: boolean;
};
export type DrillAction = (cell: DrillCell) => void;
export const chartTitles = {
  table: "表格",
  kpi: "指标卡",
  line: "折线图",
  bar: "柱状图",
  pie: "饼图",
} as const;
export function periodLabel(p?: Period) {
  return !p ? "—" : p.from === p.to ? p.to : `${p.from} 至 ${p.to}`;
}
export function bucketLabel(b?: Bucket) {
  if (!b) return "—";
  return [
    b.kind === "comparison" && "对照",
    periodLabel(b),
    b.observation?.occurrence?.title,
    b.observation?.status === "not_observed" && "未观测",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function formatValue(value: ResultRow[string], col: ColumnMetadata) {
  if (value == null) return "—";
  if (typeof value !== "number" || col.role !== "measure") return String(value);
  const percent = col.format === "percent" || col.format === "percentage_point";
  const digits = col.format === "integer" ? 0 : (col.decimals ?? 1);
  const [coefficient, exponent = "0"] = String(value).split("e");
  const scaled = percent ? Number(`${coefficient}e${Number(exponent) + 2}`) : value;
  const n = roundHalfUp(scaled, digits).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return (
    (col.format === "currency" ? "¥" : "") +
    n +
    (col.format === "percent" ? "%" : col.format === "percentage_point" ? " pp" : "")
  );
}
export function channelPool(result: QueryResult) {
  const dimensions = result.columns
    .filter((c) => c.role === "dimension" && !c.label_for)
    .map((c) => c.key);
  const measures = result.columns.filter((c) => c.role === "measure");
  return {
    dimensions,
    measures: measures.map((c) => c.key),
    scales: Object.fromEntries(
      measures.map((c) => [
        c.key,
        c.format === "integer" || c.format === "decimal" ? "number" : (c.format ?? "number"),
      ]),
    ),
  };
}
export function drillCell(
  result: QueryResult,
  row: ResultRow,
  col: ColumnMetadata,
  summary = false,
): DrillCell | undefined {
  if (!col.drilldown_available || row[col.key] == null) return;
  const coords: ResultRow = {};
  if (!summary)
    for (const c of result.columns)
      if (c.role === "dimension" && !c.label_for) coords[c.key] = row[c.key];
  return {
    column: col.key,
    metric: col.metric,
    cell_coordinates: coords,
    bucket_idx: Number(row.bucket_idx),
    ...(summary && { summary: true }),
  };
}
export function compilePresentation(result: QueryResult, intent: Presentation) {
  const prefs = intent.preferences ?? {};
  const table = (hint?: string) => ({ type: "table" as const, hint, result, prefs });
  if (intent.type === "table") return table();
  const channels = assignChannels(intent.type, channelPool(result), intent);
  if (!channels || !result.rows.length) return table("当前分组和指标适合用表格查看。");
  const { buckets, selection_scope } = result.metadata;
  const column = (key: string) => result.columns.find((c) => c.key === key)!;
  if (intent.type === "kpi") {
    const anchor = selection_scope.anchor_bucket;
    const primary = result.rows.find((r) => r.bucket_idx === anchor);
    if (!primary) return table("所选期间暂无指标值，可查看期间明细。");
    const offset = buckets.slice(0, anchor).filter((b) => b.kind === "primary").length;
    const comparison = buckets.map((b, i) => ({ b, i })).filter(({ b }) => b.kind === "comparison")[
      offset
    ]?.i;
    return {
      type: "kpi" as const,
      result,
      prefs,
      primary,
      baseline: result.rows.find((r) => r.bucket_idx === comparison),
      columns: channels.y.map(column),
    };
  }
  if (intent.type !== "line" && buckets.length > 1)
    return table("按类别绘图需要一个期间，可缩短时间范围或选择折线图。");
  if (intent.type === "line" && buckets.length < 2)
    return table("折线图需要多个期间，可在时间栏选择按月展开。");
  const keys = [...channels.y, ...(channels.y2 ?? [])];
  const categories = new Map<string, number>();
  const labels: string[] = [];
  type Point = { value: number | null; row: ResultRow };
  type Series = {
    name: string;
    col: ColumnMetadata;
    color: string;
    form: "bar" | "line" | "pie";
    axis: number;
    points: (Point | null)[];
  };
  const series = new Map<string, Series>();
  for (const row of result.rows) {
    const x = channels.x;
    const coord = JSON.stringify(x ? row[x] : row.bucket_idx);
    let idx = categories.get(coord);
    if (idx === undefined) {
      idx = categories.size;
      categories.set(coord, idx);
      const labelKey = result.columns.find((c) => c.label_for === x && x)?.key;
      labels.push(
        x ? String(row[labelKey ?? x] ?? "—") : bucketLabel(buckets[Number(row.bucket_idx)]),
      );
    }
    for (const key of keys) {
      const group = channels.groupBy;
      const id = JSON.stringify([key, group ? row[group] : null]);
      let s = series.get(id);
      if (!s) {
        const col = column(key),
          style = prefs.series?.[key];
        s = {
          name: group ? String(row[group] ?? "—") : col.title,
          col,
          color: (!group && style?.color) || CHART_SERIES[series.size % CHART_SERIES.length].light,
          form: intent.type === "pie" ? "pie" : (style?.form ?? intent.type),
          axis: channels.y2?.includes(key) ? 1 : 0,
          points: [],
        };
        series.set(id, s);
      }
      if (s.points[idx]) return table("同一图表坐标包含多行，可调整分组后绘图。");
      const v = row[key];
      s.points[idx] = { row, value: typeof v === "number" ? v : null };
    }
  }
  if (
    intent.type === "pie" &&
    ![...series.values()].every(
      (s) =>
        s.points.every((p) => (p?.value ?? 0) >= 0) && s.points.some((p) => (p?.value ?? 0) > 0),
    )
  )
    return table("饼图需要非负数值，并且至少有一项大于零。");
  return { type: intent.type, result, prefs, labels, series: [...series.values()] };
}
export type ViewModel = ReturnType<typeof compilePresentation>;
