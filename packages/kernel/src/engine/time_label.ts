import { PERIOD_EDGE_LABEL, TIME_UNIT_LABEL } from "../protocol/reading.ts";
import type { TimeUnit } from "../protocol/schema_primitives.ts";
import { own, type TimeGrain } from "../protocol/types.ts";
import {
  isPeriodEdge,
  periodEdge,
  type PeriodGrain,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";

/** Names of a period's record at the clock, of its days up to the clock, and of it all. */
const PERIOD_TEXT: Record<PeriodGrain, { observed: string; to_date: string; whole: string }> = {
  week: { observed: "观察当周", to_date: "观察当周", whole: "当周" },
  month: { observed: "观察月末", to_date: "观察当月", whole: "当月" },
  quarter: { observed: "观察季度", to_date: "季初至今", whole: "当季" },
  year: { observed: "观察年度", to_date: "年初至今", whole: "全年" },
};

function shifted(base: string, amount: number, unit: TimeUnit): string {
  if (amount === 0) return base;
  return `${base}${amount < 0 ? "前" : "后"} ${Math.abs(amount)} ${TIME_UNIT_LABEL[unit]}`;
}

/**
 * The span a binding reads of a source whose own period is `grain`, in words. `param` words a
 * parameter by the value bound to it.
 */
export function timeLabel(
  binding: TimeBinding,
  param: (name: string) => string,
  grain?: TimeGrain,
): string {
  function point(t: TimeExpr): string {
    if (isPeriodEdge(t)) {
      const { edge, grain } = periodEdge(t.kind);
      return `${t.of.kind === "clock" ? "" : point(t.of)}${PERIOD_EDGE_LABEL[grain][edge]}`;
    }
    switch (t.kind) {
      case "clock":
        return "观察时点";
      case "shift":
      case "shift_event":
        return shifted(point(t.of), t.amount, t.unit);
      case "event_col":
        return t.column;
      case "literal_date":
      case "literal_month":
        return t.value;
      case "literal_year":
        return `${t.value} 年`;
      case "param_ref":
        return param(t.param);
    }
  }
  /** Where a span begins: counted back from the start of the year, a month goes by its own name. */
  function opening(t: TimeExpr): string {
    const fromNewYear =
      t.kind === "shift" &&
      t.unit === "month" &&
      t.of.kind === "start_of_year" &&
      t.of.of.kind === "clock";
    return fromNewYear && t.amount < 0 && t.amount >= -12 ? `上年 ${13 + t.amount} 月` : point(t);
  }
  switch (binding.mode) {
    case "at": {
      const period = binding.point.kind === "clock" && grain && own(PERIOD_TEXT, grain);
      return period ? period.observed : `${point(binding.point)}当期`;
    }
    case "during": {
      const { from, to } = binding;
      if (isPeriodEdge(from) && periodEdge(from.kind).edge === "start") {
        const period = periodEdge(from.kind).grain;
        if (from.of.kind === "clock" && to.kind === "clock") return PERIOD_TEXT[period].to_date;
        const closes = isPeriodEdge(to) && to.kind === `end_of_${period}`;
        if (closes && JSON.stringify(from.of) === JSON.stringify(to.of))
          return `${point(from.of)}${PERIOD_TEXT[period].whole}`;
      }
      return `${opening(from)}至${point(to)}`;
    }
    case "latest_on_or_before":
      return `截至${point(binding.point)}最新一期`;
    case "all_history":
      return "全历史";
  }
}
