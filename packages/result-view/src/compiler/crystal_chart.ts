import type { CrystalBoxPayload, KernelCell, OutputColumn } from "@pa/kernel/protocol";
import { buildCartesianChart, buildHorizontalBarChart, seriesColorAt } from "../chart_config.ts";
import type {
  ChartRow,
  ChartSourceRow,
  ColumnFormat,
  SeriesDef,
  ViewChart,
} from "../components/ViewModels.ts";

export interface CompiledCrystalChart {
  chart: ViewChart<"line" | "bar">;
  measureOptions: OutputColumn[];
  activeMeasureKey?: string;
}

const MAX_SERIES = 8;
const MAX_CATEGORICAL_ROWS = 20;
const MAX_MULTI_MEASURES = 4;

function formatOf(column: OutputColumn): { format: ColumnFormat; decimals?: number } {
  switch (column.quantity) {
    case "rate":
      return { format: "percent", decimals: 1 };
    case "stock":
    case "flow":
      return { format: "integer" };
    case "duration":
      return { format: "decimal", decimals: 1 };
    default:
      return { format: "number" };
  }
}

function numericOf(cell: KernelCell | undefined): number | null {
  if (!cell || cell.suppressed || typeof cell.value !== "number" || !Number.isFinite(cell.value))
    return null;
  return cell.value;
}

function labelOf(cell: KernelCell | undefined): string {
  if (!cell || cell.value === null || cell.value === undefined) return "未分类";
  if (typeof cell.value === "boolean") return cell.value ? "是" : "否";
  return String(cell.value);
}

function orderRank(orderedValues: readonly string[] | undefined, value: string): number {
  if (!orderedValues?.length) return -1;
  const idx = orderedValues.indexOf(value);
  return idx >= 0 ? idx : orderedValues.length;
}

function assignAxes(measures: OutputColumn[]): (0 | 1)[] {
  const firstIsRate = measures[0]?.quantity === "rate";
  return measures.map((m) => ((m.quantity === "rate") === firstIsRate ? 0 : 1));
}

function orderedClocks(payload: CrystalBoxPayload, clockKey: string): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const label of payload.meta.clock_points) {
    if (!seen.has(label)) {
      seen.add(label);
      ordered.push(label);
    }
  }
  const present = new Set<string>();
  for (const row of payload.rows) {
    const raw = row[clockKey]?.value;
    if (typeof raw === "string") {
      present.add(raw);
      if (!seen.has(raw)) {
        seen.add(raw);
        ordered.push(raw);
      }
    }
  }
  return ordered.filter((c) => present.has(c));
}

function compileMultiClock(
  payload: CrystalBoxPayload,
  clockKey: string,
  dims: OutputColumn[],
  measures: OutputColumn[],
  measureKey?: string,
): CompiledCrystalChart | null {
  const clocks = orderedClocks(payload, clockKey);
  if (clocks.length < 2) return null;
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));

  if (dims.length === 0) {
    const picked = measures.slice(0, MAX_MULTI_MEASURES);
    const axes = assignAxes(picked);
    const rows: ChartRow[] = clocks.map(() => ({}));
    const sourceRows: ChartSourceRow[] = clocks.map(() => ({}));
    const populatedClocks = new Set<number>();
    let nonNull = 0;
    for (let r = 0; r < payload.rows.length; r++) {
      const row = payload.rows[r]!;
      const clk = row[clockKey]?.value;
      const pos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
      if (pos === undefined) continue;
      sourceRows[pos]!.row = r;
      for (let s = 0; s < picked.length; s++) {
        const val = numericOf(row[picked[s]!.key]);
        rows[pos]![`s${s}`] = val;
        if (val !== null) {
          nonNull++;
          populatedClocks.add(pos);
        }
      }
    }
    if (nonNull < 2 || populatedClocks.size < 2) return null;
    const series: SeriesDef[] = picked.map((m, i) => ({
      key: `s${i}`,
      name: m.title,
      column: m.key,
      ...formatOf(m),
      axis: axes[i]!,
      mark: "line",
      color: seriesColorAt(i),
    }));
    return {
      chart: buildCartesianChart({
        form: "line",
        categories: clocks,
        rows,
        sourceRows,
        series,
        markLatest: true,
      }),
      measureOptions: [],
    };
  }

  if (dims.length !== 1) return null;
  const dim = dims[0]!;
  const active = measures.find((m) => m.key === measureKey) ?? measures[0]!;
  const seenGroups = new Set<string>();
  const rawGroups: string[] = [];
  for (const row of payload.rows) {
    const name = labelOf(row[dim.key]);
    if (!seenGroups.has(name)) {
      seenGroups.add(name);
      rawGroups.push(name);
    }
  }
  const groups = dim.ordered_values?.length
    ? rawGroups.toSorted(
        (a, b) => orderRank(dim.ordered_values, a) - orderRank(dim.ordered_values, b),
      )
    : rawGroups;
  const groupIndex = new Map(groups.map((name, i) => [name, i]));
  if (groups.length === 0 || groups.length > MAX_SERIES) return null;

  const rows: ChartRow[] = clocks.map(() => ({}));
  const sourceRows: ChartSourceRow[] = clocks.map(() => ({ series: {} }));
  const populatedClocks = new Set<number>();
  let nonNull = 0;
  for (let r = 0; r < payload.rows.length; r++) {
    const row = payload.rows[r]!;
    const clk = row[clockKey]?.value;
    const cPos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    const gPos = groupIndex.get(labelOf(row[dim.key]));
    if (cPos === undefined || gPos === undefined) continue;
    const key = `s${gPos}`;
    const val = numericOf(row[active.key]);
    rows[cPos]![key] = val;
    if (val !== null) {
      nonNull++;
      populatedClocks.add(cPos);
      sourceRows[cPos]!.series![key] = r;
    }
  }
  if (nonNull < 2 || populatedClocks.size < 2) return null;

  const fmt = formatOf(active);
  const series: SeriesDef[] = groups.map((name, i) => ({
    key: `s${i}`,
    name,
    column: active.key,
    ...fmt,
    axis: 0,
    mark: "line",
    color: seriesColorAt(i),
  }));
  return {
    chart: buildCartesianChart({
      form: "line",
      categories: clocks,
      rows,
      sourceRows,
      series,
      markLatest: true,
    }),
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
  };
}

function compileCategorical(
  payload: CrystalBoxPayload,
  dim: OutputColumn,
  measures: OutputColumn[],
  measureKey?: string,
): CompiledCrystalChart | null {
  if (payload.rows.length < 2 || payload.rows.length > MAX_CATEGORICAL_ROWS) return null;
  const rawIndices = payload.rows.map((_, i) => i);
  const indices = dim.ordered_values?.length
    ? rawIndices.toSorted(
        (a, b) =>
          orderRank(dim.ordered_values, labelOf(payload.rows[a]![dim.key])) -
          orderRank(dim.ordered_values, labelOf(payload.rows[b]![dim.key])),
      )
    : rawIndices;
  const categories: string[] = [];
  const seen = new Set<string>();
  for (const r of indices) {
    const name = labelOf(payload.rows[r]![dim.key]);
    if (seen.has(name)) return null;
    seen.add(name);
    categories.push(name);
  }

  const singleMode = measures.length === 1 || measures.length > MAX_MULTI_MEASURES;
  if (singleMode) {
    const active = measures.find((m) => m.key === measureKey) ?? measures[0]!;
    const rows: ChartRow[] = [];
    const sourceRows: ChartSourceRow[] = [];
    let nonNull = 0;
    for (const r of indices) {
      const val = numericOf(payload.rows[r]![active.key]);
      if (val !== null) nonNull++;
      rows.push({ s0: val });
      sourceRows.push(val !== null ? { row: r } : {});
    }
    if (nonNull < 2) return null;
    const fmt = formatOf(active);
    return {
      chart: buildHorizontalBarChart({
        categories,
        rows,
        sourceRows,
        categoryTitle: dim.title,
        format: fmt.format,
        series: [
          {
            key: "s0",
            name: active.title,
            column: active.key,
            ...fmt,
            axis: 0,
            mark: "bar",
            color: seriesColorAt(0),
          },
        ],
      }),
      measureOptions: measures.length > 1 ? measures : [],
      activeMeasureKey: active.key,
    };
  }

  const axes = assignAxes(measures);
  const rows: ChartRow[] = [];
  const sourceRows: ChartSourceRow[] = [];
  let nonNull = 0;
  for (const r of indices) {
    const entry: ChartRow = {};
    const src: ChartSourceRow = { series: {} };
    for (let s = 0; s < measures.length; s++) {
      const val = numericOf(payload.rows[r]![measures[s]!.key]);
      entry[`s${s}`] = val;
      if (val !== null) {
        nonNull++;
        src.series![`s${s}`] = r;
      }
    }
    rows.push(entry);
    sourceRows.push(src);
  }
  if (nonNull < 2) return null;
  const series: SeriesDef[] = measures.map((m, i) => ({
    key: `s${i}`,
    name: m.title,
    column: m.key,
    ...formatOf(m),
    axis: axes[i]!,
    mark: "bar",
    color: seriesColorAt(i),
  }));
  return {
    chart: buildCartesianChart({
      form: "bar",
      categories,
      rows,
      sourceRows,
      series,
    }),
    measureOptions: [],
  };
}

/** Compiles a `CrystalBoxPayload` into a native `@pa/result-view` chart when chart-worthy. */
export function compileCrystalChart(
  payload: CrystalBoxPayload,
  measureKey?: string,
): CompiledCrystalChart | null {
  const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  if (payload.rows.length < 2 || measures.length === 0) return null;
  const preferredMeasure = measureKey ?? payload.primary_measure;
  const clockCol = payload.columns.find((c) => c.role === "clock");
  const dims = payload.columns.filter((c) => c.role === "dimension");
  if (clockCol) {
    const multi = compileMultiClock(payload, clockCol.key, dims, measures, preferredMeasure);
    if (multi) return multi;
    const clocks = orderedClocks(payload, clockCol.key);
    if (clocks.length > 1) return null;
  }
  if (dims.length === 1) return compileCategorical(payload, dims[0]!, measures, preferredMeasure);
  return null;
}
