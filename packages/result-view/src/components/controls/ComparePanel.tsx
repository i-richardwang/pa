import {
  type CrystalBoxPayload,
  periodText,
  type QueryComparisonKind,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { Check, ChevronRight } from "lucide-react";
import { useState } from "react";
import { menuItem } from "../control_kit.tsx";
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

export const compareSummary = ({ comparison }: CrystalBoxPayload) =>
  comparison && COMPARISON_LABEL[comparison.kind];

export function ComparePanel({ payload, host, edit, close }: PanelProps) {
  const [slicing, setSlicing] = useState(false);
  const kind = payload.comparison?.kind;
  const pick = (compare_to: "yoy" | "mom" | null) => {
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
  if (slicing)
    return (
      <FilterEditor
        payload={payload}
        host={host}
        applyLabel="应用对照"
        onCancel={() => setSlicing(false)}
        onApply={(filter) => compare(filter.column, filter)}
        onCompareAll={compare}
      />
    );
  return (
    <div className="flex flex-col gap-0.5">
      {option("无对比", !kind, () => pick(null))}
      {option("同比", kind === "yoy", () => pick("yoy"))}
      {option("环比", kind === "mom", () => pick("mom"))}
      {((host.dimensions ?? payload.controls?.dimensions)?.length ?? 0) > 0 && (
        <button
          type="button"
          aria-pressed={kind === "peer"}
          className={menuItem}
          onClick={() => setSlicing(true)}
        >
          切片对照…
          {kind === "peer" ? (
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
