import {
  BusinessComparisonSchema,
  type BusinessComparison,
  periodText,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { Check, ChevronRight } from "lucide-react";
import { useState } from "react";
import { menuItem, field, primaryButton, PanelBack, Segmented } from "../control_kit.tsx";
import { useRowFocus } from "../use_panel_navigation.ts";
import { FilterEditor } from "../FilterControl.tsx";
import type { PanelProps } from "./control_props.ts";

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
      <PanelBack label="对比方式" title="指定对照时间" onBack={back} />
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
      <div className="pa-picker-footer flex justify-end">
        <button className={primaryButton} type="submit" disabled={!choice.success}>
          应用对照时间
        </button>
      </div>
    </form>
  );
}

export function ComparePanel({ payload, host, edit, navigation, close }: PanelProps) {
  const [panel, setPanel] = useState<"menu" | "slice" | "time">("menu");
  const { rowRef, restore } = useRowFocus();
  function back() {
    restore(panel);
    setPanel("menu");
  }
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
  const option = (
    label: string,
    active: boolean,
    onClick: () => void,
    ref?: React.Ref<HTMLButtonElement>,
  ) => (
    <button ref={ref} type="button" aria-pressed={active} className={menuItem} onClick={onClick}>
      {label}
      {active && <Check className="size-3.5 text-blue-base" />}
    </button>
  );
  const twoYears = !!time && "shift" in spec && "years" in spec.shift && spec.shift.years === -2;
  if (panel === "time") return <TimeEditor spec={spec} pick={pick} back={back} />;
  if (panel === "slice")
    return (
      <FilterEditor
        payload={payload}
        host={host}
        navigation={<PanelBack label="对比方式" title="切片对照" onBack={back} />}
        applyLabel="应用对照"
        onCancel={back}
        onApply={(filter) => compare(filter.column, filter)}
        onCompareAll={compare}
      />
    );
  return (
    <div className="flex flex-col gap-0.5">
      {navigation}
      {option("无对比", !kind, () => pick(null))}
      {option("同比", kind === "yoy", () => pick("yoy"))}
      {option("环比", kind === "mom", () => pick("mom"))}
      {option("两年前同期", twoYears, () => pick({ shift: { years: -2 } }))}
      {option("指定对照时间…", !!time && !twoYears, () => setPanel("time"), rowRef("time"))}
      {((host.dimensions ?? payload.controls?.dimensions)?.length ?? 0) > 0 && (
        <button
          type="button"
          ref={rowRef("slice")}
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
