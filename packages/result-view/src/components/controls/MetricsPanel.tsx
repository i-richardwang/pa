import { isLocalMetricRef, type ViewMetricRef } from "@pa/kernel/protocol";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useState } from "react";
import { metricTitle } from "../../view_edit.ts";
import {
  field,
  ListNote,
  menuItem,
  PopupFooter,
  primaryButton,
  quietButton,
  SearchField,
  tag,
} from "../control_kit.tsx";
import type { PanelProps } from "./control_props.ts";

export function MetricsPanel({ payload, host, edit, close }: PanelProps) {
  const [refs, setRefs] = useState<ViewMetricRef[]>(payload.view_spec.metrics);
  const [needle, setNeedle] = useState("");
  const available = host.availableMetrics ?? [];
  const title = (ref: ViewMetricRef) => metricTitle(ref, payload, available);
  const query = needle.trim().toLowerCase();
  const addable = available.filter(
    (m) =>
      !refs.some((r) => !isLocalMetricRef(r) && r.unit_id === m.id) &&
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
    <>
      <ul className="m-0 list-none space-y-0.5 p-0">
        {refs.map((ref, i) => (
          <li
            key={`${isLocalMetricRef(ref) ? "local:" : ""}${ref.as ?? ref.unit_id}`}
            className="flex items-center gap-1 px-2 py-1 text-xs"
          >
            <span className="min-w-0 flex-1 truncate text-primary">{title(ref)}</span>
            {isLocalMetricRef(ref) && <span className={tag}>临时</span>}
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
      <div className="mt-1 pa-fade-y max-h-48 space-y-0.5 overflow-y-auto">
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
          <ListNote>{query ? "没有匹配的指标可添加" : "没有可添加的指标"}</ListNote>
        )}
      </div>
      <PopupFooter note={`共 ${refs.length} 项指标`}>
        <button type="button" className={quietButton} onClick={close}>
          取消
        </button>
        <button
          type="button"
          className={primaryButton}
          onClick={() => {
            close();
            edit({ metrics: refs });
          }}
        >
          更新指标
        </button>
      </PopupFooter>
    </>
  );
}
