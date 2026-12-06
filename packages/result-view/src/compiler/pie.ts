import {
  companionShareColumn,
  resultNumber,
  type PresentationPlan,
  type QueryResult,
} from "@pa/semantic";
import { buildPieChart } from "../chart_config.ts";
import type { ChartSourceRow, ViewChart } from "../components/ViewModels.ts";
import { buildLabelColumnMap, resolveDimensionDisplay } from "./result_coordinates.ts";

export function compilePie(
  result: QueryResult,
  plan: Extract<PresentationPlan, { type: "pie" }>,
): ViewChart<"pie"> {
  const { category, measure, total, values } = plan;
  const labelColumn = buildLabelColumnMap(result).get(category);
  const shareColumn = companionShareColumn(result, measure);
  const sourceRows: ChartSourceRow[] = [];
  const rows = result.rows.map((row, source) => {
    const value = values[source];
    const share = shareColumn ? resultNumber(row[shareColumn.key]) : null;
    sourceRows.push(value !== null && measure.drilldown_available === true ? { row: source } : {});
    return {
      label: resolveDimensionDisplay(row, category, labelColumn).label,
      value,
      share: share ?? (value === null ? null : value / total),
    };
  });
  return buildPieChart({
    seriesName: measure.title,
    column: measure.drilldown_available === true ? measure.key : undefined,
    format: measure.format ?? "number",
    decimals: measure.decimals,
    total,
    rows,
    sourceRows,
  });
}
