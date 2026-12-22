import type { ViewMetricRef } from "@pa/kernel/protocol";
import { ArrowDown, ArrowUp, ListPlus, Plus, X } from "lucide-react";
import { useState } from "react";
import { metricTitle } from "../../view_edit.ts";
import {
  ControlPopup,
  field,
  menuItem,
  PopupFooter,
  primaryButton,
  quietButton,
  SearchField,
} from "../control_kit.tsx";
import type { EditControlProps } from "./control_props.ts";

export function MetricsControl({ payload, host, edit }: EditControlProps) {
  const [open, setOpen] = useState(false);
  const [refs, setRefs] = useState<ViewMetricRef[]>([]);
  const [needle, setNeedle] = useState("");
  const available = host.availableMetrics ?? [];
  const title = (ref: ViewMetricRef) => metricTitle(ref, payload, available);
  const query = needle.trim().toLowerCase();
  const addable = available.filter(
    (m) =>
      !refs.some((r) => r.unit_id === m.id) &&
      (!query || `${m.title} ${m.id}`.toLowerCase().includes(query)),
  );
  const move = (index: number, delta: number) =>
    setRefs((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item!);
      return next;
    });
  const step =
    "grid size-5 cursor-pointer place-items-center rounded-sm text-secondary hover:bg-trans-5 hover:text-primary disabled:cursor-default disabled:opacity-30 pa-focus";
  return (
    <ControlPopup
      icon={<ListPlus />}
      label="指标"
      value={String(payload.view_spec.metrics.length)}
      popupLabel="增减指标"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setRefs(payload.view_spec.metrics);
          setNeedle("");
        }
        setOpen(next);
      }}
      disabled={host.busy}
      wide
    >
      <ul className="m-0 list-none space-y-0.5 p-0">
        {refs.map((ref, i) => (
          <li key={ref.as ?? ref.unit_id} className="flex items-center gap-1 px-2 py-1 text-xs">
            <span className="min-w-0 flex-1 truncate text-primary">{title(ref)}</span>
            <button
              type="button"
              aria-label={`上移 ${title(ref)}`}
              disabled={i === 0}
              className={step}
              onClick={() => move(i, -1)}
            >
              <ArrowUp className="size-3" />
            </button>
            <button
              type="button"
              aria-label={`下移 ${title(ref)}`}
              disabled={i === refs.length - 1}
              className={step}
              onClick={() => move(i, 1)}
            >
              <ArrowDown className="size-3" />
            </button>
            <button
              type="button"
              aria-label={`移除 ${title(ref)}`}
              disabled={refs.length === 1}
              className={step}
              onClick={() => setRefs(refs.filter((_, j) => j !== i))}
            >
              <X className="size-3" />
            </button>
          </li>
        ))}
      </ul>
      <SearchField
        label="搜索可添加指标"
        value={needle}
        onChange={setNeedle}
        className={`${field} mt-2`}
      />
      <div className="mt-1 max-h-48 space-y-0.5 overflow-y-auto">
        {addable.map((metric) => (
          <button
            key={metric.id}
            type="button"
            className={`${menuItem} justify-start`}
            onClick={() => setRefs([...refs, { unit_id: metric.id }])}
          >
            <Plus className="size-3 shrink-0 text-secondary" />
            <span className="truncate">{metric.title}</span>
          </button>
        ))}
        {addable.length === 0 && (
          <p className="py-3 text-center text-2xs text-secondary">没有可添加的指标</p>
        )}
      </div>
      <PopupFooter note={`共 ${refs.length} 项指标`}>
        <button type="button" className={quietButton} onClick={() => setOpen(false)}>
          取消
        </button>
        <button
          type="button"
          className={primaryButton}
          onClick={() => {
            setOpen(false);
            edit({ metrics: refs });
          }}
        >
          更新指标
        </button>
      </PopupFooter>
    </ControlPopup>
  );
}
