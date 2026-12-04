import { z } from "zod";
import type { CubeGateway, CubeSecurityContext } from "../ports/cube_gateway.js";
import { memberDisplayTitle } from "./member_presentation.js";
import { executeBoundedMetricQuery } from "./metric_executor.js";
import {
  METRIC_QUERY_PLAN_SCHEMA,
  metricOutputMembers,
  type MetricQueryPlan,
} from "./metric_planner.js";
import { applyValueOrder } from "./value_order.js";

// 对齐 Cube /v1/load 默认行上限 50000。
export const EXPORT_MAX_ROWS = 50000;

export const EXPORT_PLAN_SCHEMA = z.union([
  METRIC_QUERY_PLAN_SCHEMA,
  z.strictObject({ kind: z.literal("analysis_view"), view_id: z.uuid() }),
]);
export type ExportPlan = z.infer<typeof EXPORT_PLAN_SCHEMA>;

export type MaterializedExport = {
  csv: string;
  rowCount: number;
  asOf: string;
  complete: boolean;
};

export async function runExport(
  cube: CubeGateway,
  plan: MetricQueryPlan,
  securityContext: CubeSecurityContext,
): Promise<MaterializedExport> {
  const cap = EXPORT_MAX_ROWS;
  const views = await cube.meta(securityContext);
  const bounded = await executeBoundedMetricQuery(cube, plan, securityContext, views, cap);
  const res = bounded.load;
  const memberKeys = res.data.length ? Object.keys(res.data[0]) : metricOutputMembers(plan);
  const titles = new Map(
    [...Object.entries(res.annotation.measures), ...Object.entries(res.annotation.dimensions)].map(
      ([name, a]) => [name, memberDisplayTitle(views, name, a.title)],
    ),
  );
  const records = applyValueOrder(
    res.data,
    { dimensions: plan.dimensions, order: plan.order },
    views,
  );
  const delivered = records.slice(0, cap);
  const columns = memberKeys.map((k) => titles.get(k) ?? k);
  const rows = delivered.map((r) =>
    memberKeys.map((k) => (r[k] ?? null) as string | number | null),
  );
  const asOf = await cube
    .timeContext()
    .then((context) => context.dataAsOf)
    .catch(() => "unknown");
  return {
    csv: toCsv(columns, rows),
    rowCount: rows.length,
    asOf,
    complete: bounded.complete,
  };
}

// 附加 UTF-8 BOM 避免 Excel 打开中文乱码。
export function toCsv(columns: string[], rows: (string | number | null)[][]): string {
  const escapeCsv = (v: string | number | null): string => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const bom = "\uFEFF";
  return `${bom}${[columns, ...rows].map((r) => r.map(escapeCsv).join(",")).join("\r\n")}\r\n`;
}
