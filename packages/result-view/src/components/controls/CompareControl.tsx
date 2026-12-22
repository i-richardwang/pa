import type { QueryComparisonKind } from "@pa/kernel/protocol";
import { Check, ChevronRight, GitCompareArrows } from "lucide-react";
import { useState } from "react";
import { ControlPopup, menuItem } from "../control_kit.tsx";
import { FilterEditor } from "../FilterControl.tsx";
import type { EditControlProps } from "./control_props.ts";

const COMPARISON_LABEL: Record<QueryComparisonKind, string> = {
  yoy: "同比",
  mom: "环比",
  peer: "切片对照",
  baseline: "官方基线",
  latest: "版本对比",
  run: "历史运行",
};

export function CompareControl({ payload, host, edit }: EditControlProps) {
  const [open, setOpen] = useState(false);
  const [slicing, setSlicing] = useState(false);
  const kind = payload.comparison?.kind;
  const pick = (compare_to: "yoy" | "mom" | null) => {
    setOpen(false);
    edit({ compare_to });
  };
  const option = (label: string, active: boolean, onClick: () => void) => (
    <button type="button" aria-pressed={active} className={menuItem} onClick={onClick}>
      {label}
      {active && <Check className="size-3.5 text-positive" />}
    </button>
  );
  return (
    <ControlPopup
      icon={<GitCompareArrows />}
      label="对比"
      value={kind ? COMPARISON_LABEL[kind] : "无"}
      popupLabel="选择对比方式"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setSlicing(false);
      }}
      disabled={host.busy}
    >
      {slicing ? (
        <FilterEditor
          payload={payload}
          host={host}
          applyLabel="应用对照"
          onCancel={() => setSlicing(false)}
          onApply={(filter) => {
            setOpen(false);
            edit({ compare_to: { filters: [filter] } });
          }}
        />
      ) : (
        <div className="flex flex-col gap-0.5">
          {option("无对比", !kind, () => pick(null))}
          {option("同比", kind === "yoy", () => pick("yoy"))}
          {option("环比", kind === "mom", () => pick("mom"))}
          {(host.dimensions?.length ?? 0) > 0 && (
            <button
              type="button"
              aria-pressed={kind === "peer"}
              className={menuItem}
              onClick={() => setSlicing(true)}
            >
              切片对照…
              {kind === "peer" ? (
                <Check className="size-3.5 text-positive" />
              ) : (
                <ChevronRight className="size-3.5 text-tertiary" />
              )}
            </button>
          )}
          {kind && kind !== "yoy" && kind !== "mom" && (
            <p className="px-2 pt-1 text-2xs text-secondary">
              当前对照：{payload.comparison?.reference_label}
            </p>
          )}
        </div>
      )}
    </ControlPopup>
  );
}
