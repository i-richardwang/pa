import type { OutputColumn, QueryComparisonDelta, Scalar } from "@pa/kernel/protocol";

export function cellLabel(value: Scalar | undefined): string {
  return value == null || String(value).trim() === "" ? "—" : String(value);
}

const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const points = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

export function formatMeasureValue(
  value: Scalar | undefined,
  column: Partial<Pick<OutputColumn, "quantity" | "scalar">>,
): string {
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value !== "number") return cellLabel(value);
  if (!Number.isFinite(value)) return "—";
  return (column.quantity === "rate" ? percent : decimal).format(value || 0).replace(/^-/, "−");
}

function signed(value: number, text: string) {
  return value > 0 ? `+${text}` : text;
}

export function formatMeasureDelta({
  quantity,
  diff,
  pct_change,
}: Pick<QueryComparisonDelta, "diff" | "quantity" | "pct_change">) {
  return {
    diff: signed(
      diff,
      quantity === "rate"
        ? `${points.format((diff || 0) * 100).replace(/^-/, "−")} pp`
        : formatMeasureValue(diff, { quantity }),
    ),
    change:
      pct_change === null
        ? null
        : signed(pct_change, formatMeasureValue(pct_change, { quantity: "rate" })),
  };
}
