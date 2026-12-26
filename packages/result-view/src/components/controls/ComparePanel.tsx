import {
  BusinessComparisonSchema,
  type BusinessComparison,
  type CrystalBoxPayload,
  periodText,
  type QueryComparisonKind,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { Check, ChevronRight } from "lucide-react";
import { useState } from "react";
import { menuItem, field, primaryButton, quietButton, Segmented } from "../control_kit.tsx";
import { FilterEditor } from "../FilterControl.tsx";
import type { PanelProps } from "./control_props.ts";

const COMPARISON_LABEL: Record<QueryComparisonKind, string> = {
  yoy: "同比",
  mom: "环比",
  peer: "切片对照",
  baseline: "官方口径",
  latest: "版本对比",
  run: "历史运行",
};

export function compareSummary({ comparison, view_spec }: CrystalBoxPayload) {
  const spec = view_spec.compare_to;
  if (typeof spec === "object") {
    if ("shift" in spec)
      return "years" in spec.shift
        ? `${-spec.shift.years} 年前同期`
        : `${-spec.shift.months} 个月前`;
    if (spec.clock) return periodText(comparison?.reference_label ?? "指定时间");
  }
  return comparison && COMPARISON_LABEL[comparison.kind];
}

function TimeEditor({
  spec,
  pick,
  back,
}: {
  spec: BusinessComparison | undefined;
  pick(value: BusinessComparison): void;
  back(): void;
}) {
  const clock = typeof spec === "object" && "clock" in spec ? spec.clock : undefined;
  const offset = typeof spec === "object" && "shift" in spec ? spec.shift : undefined;
  const [unit, setUnit] = useState<"years" | "months" | "fixed">(
    clock ? "fixed" : spec === "mom" || (offset && "months" in offset) ? "months" : "years",
  );
  const [amount, setAmount] = useState(
    offset
      ? String(-("years" in offset ? offset.years : offset.months))
      : typeof spec === "string"
        ? "1"
        : "2",
  );
  const [at, setAt] = useState(clock?.kind === "point" ? clock.at : "");
  const choice = BusinessComparisonSchema.safeParse(
    unit === "fixed"
      ? { clock: { kind: "point", at: at.trim() } }
      : { shift: { [unit]: /^\d+$/.test(amount) ? -Number(amount) : NaN } },
  );
  return (
    <form
      className="grid gap-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (choice.success) pick(choice.data);
      }}
    >
      <Segmented
        label="时间类型"
        value={unit}
        onChange={setUnit}
        options={[
          { value: "years", label: "年前同期" },
          { value: "months", label: "个月前" },
          { value: "fixed", label: "固定时点" },
        ]}
      />
      {unit === "fixed" ? (
        <label>
          对照时点
          <input
            aria-label="对照时点"
            placeholder="2024-11"
            className={field}
            value={at}
            onChange={(e) => setAt(e.target.value)}
          />
        </label>
      ) : (
        <label>
          向前偏移
          <input
            aria-label="偏移期数"
            className={field}
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
      )}
      <div className="flex items-center justify-between gap-2">
        <button type="button" className={quietButton} onClick={() => back()}>
          返回
        </button>
        <button className={primaryButton} type="submit" disabled={!choice.success}>
          应用对照时间
        </button>
      </div>
    </form>
  );
}

export function ComparePanel({ payload, host, edit, close }: PanelProps) {
  const [panel, setPanel] = useState<"menu" | "slice" | "time">("menu");
  const kind = payload.comparison?.kind;
  const spec = payload.view_spec.compare_to;
  const time = typeof spec === "object" && ("shift" in spec || !!spec.clock);
  const pick = (compare_to: BusinessComparison | null) => {
    close();
    edit({ compare_to });
  };
  // The peer receives a complete filter list. Only the chosen column changes.
  const compare = (column: string, next?: ViewFilter) => {
    const base = payload.view_spec.filters ?? [];
    const at = base.findIndex((filter) => filter.column === column);
    const filters = base.filter((filter) => filter.column !== column);
    if (next) filters.splice(at < 0 ? filters.length : at, 0, next);
    close();
    edit({ compare_to: { filters } });
  };
  const option = (label: string, active: boolean, onClick: () => void) => (
    <button type="button" aria-pressed={active} className={menuItem} onClick={onClick}>
      {label}
      {active && <Check className="size-3.5 text-blue-base" />}
    </button>
  );
  const twoYears = !!time && "shift" in spec && "years" in spec.shift && spec.shift.years === -2;
  if (panel === "time") return <TimeEditor spec={spec} pick={pick} back={() => setPanel("menu")} />;
  if (panel === "slice")
    return (
      <FilterEditor
        payload={payload}
        host={host}
        applyLabel="应用对照"
        onCancel={() => setPanel("menu")}
        onApply={(filter) => compare(filter.column, filter)}
        onCompareAll={compare}
      />
    );
  return (
    <div className="flex flex-col gap-0.5">
      {option("无对比", !kind, () => pick(null))}
      {option("同比", kind === "yoy", () => pick("yoy"))}
      {option("环比", kind === "mom", () => pick("mom"))}
      {option("两年前同期", twoYears, () => pick({ shift: { years: -2 } }))}
      {option("指定对照时间…", !!time && !twoYears, () => setPanel("time"))}
      {((host.dimensions ?? payload.controls?.dimensions)?.length ?? 0) > 0 && (
        <button
          type="button"
          aria-pressed={kind === "peer" && !time}
          className={menuItem}
          onClick={() => setPanel("slice")}
        >
          对照人群 · 切片对照…
          {kind === "peer" && !time ? (
            <Check className="size-3.5 text-blue-base" />
          ) : (
            <ChevronRight className="size-3.5 text-tertiary" />
          )}
        </button>
      )}
      {kind && kind !== "yoy" && kind !== "mom" && (
        <p className="px-2 pt-1 text-2xs text-secondary">
          当前对照：{periodText(payload.comparison?.reference_label ?? "")}
        </p>
      )}
    </div>
  );
}
