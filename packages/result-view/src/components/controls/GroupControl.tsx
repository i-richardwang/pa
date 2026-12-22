import { activeGroupBy } from "@pa/kernel/protocol";
import { Check, Layers, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { columnTitle } from "../../view_edit.ts";
import {
  ControlPopup,
  menuItem,
  PopupFooter,
  primaryButton,
  quietButton,
} from "../control_kit.tsx";
import type { EditControlProps } from "./control_props.ts";

const MAX_GROUP_DIMENSIONS = 3;

export function GroupControl({ payload, host, edit }: EditControlProps) {
  const [open, setOpen] = useState(false);
  const current = useMemo(() => activeGroupBy(payload), [payload]);
  const [draft, setDraft] = useState<string[] | null>(null);
  const options = (host.dimensions ?? []).filter((d) => d.groupable);
  const title = (key: string) => columnTitle(key, host.dimensions, payload.columns);
  const commit = (group_by: string[]) => {
    setOpen(false);
    edit({ group_by });
  };
  const stacking = draft !== null;
  // Crossed columns always show their order; a single one is marked by its name instead.
  const order = draft ?? (current.length > 1 ? current : []);
  return (
    <ControlPopup
      icon={<Layers />}
      label="分组"
      value={current.length ? current.map(title).join(" × ") : "整体"}
      popupLabel="选择分组维度"
      open={open}
      onOpenChange={(next) => {
        setDraft(null);
        setOpen(next);
      }}
      disabled={host.busy}
    >
      <p className="px-2 pb-1.5 text-2xs text-tertiary">点名称立即切换，点右侧 + 可叠加交叉</p>
      <button type="button" className={menuItem} onClick={() => commit([])}>
        整体（不分组）
        {current.length === 0 && !stacking && <Check className="size-3.5 text-positive" />}
      </button>
      <div className="mt-1 max-h-56 space-y-0.5 overflow-y-auto border-trans-10 border-t pt-1">
        {options.map((option) => {
          const position = order.indexOf(option.key);
          const sole = !stacking && current.length === 1 && current[0] === option.key;
          return (
            <div key={option.key} className="flex items-center gap-1 pr-1">
              <button type="button" className={menuItem} onClick={() => commit([option.key])}>
                <span className="truncate">{option.title}</span>
                {sole && <Check className="size-3.5 shrink-0 text-positive" />}
              </button>
              <button
                type="button"
                aria-pressed={position >= 0}
                aria-label={`叠加维度 ${option.title}`}
                onClick={() =>
                  setDraft((prev) => {
                    const base = prev ?? current;
                    if (base.includes(option.key)) return base.filter((k) => k !== option.key);
                    return base.length >= MAX_GROUP_DIMENSIONS ? base : [...base, option.key];
                  })
                }
                className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm border border-trans-15 text-2xs text-secondary hover:text-primary aria-pressed:border-interactive-base aria-pressed:bg-interactive-base aria-pressed:text-surface-primary pa-focus"
              >
                {position >= 0 ? position + 1 : <Plus className="size-3" />}
              </button>
            </div>
          );
        })}
      </div>
      {draft && (
        <PopupFooter note={draft.length ? `已选 ${draft.length} 个维度` : "整体"}>
          <button type="button" className={quietButton} onClick={() => setDraft(null)}>
            取消
          </button>
          <button type="button" className={primaryButton} onClick={() => commit(draft)}>
            应用
          </button>
        </PopupFooter>
      )}
    </ControlPopup>
  );
}
