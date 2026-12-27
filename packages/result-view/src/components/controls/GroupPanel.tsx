import { Check, Plus } from "lucide-react";
import { useState } from "react";
import { cardGrouping } from "@pa/kernel/protocol";
import { columnTitle } from "../../view_edit.ts";
import {
  SearchField,
  ListNote,
  menuItem,
  PopupFooter,
  primaryButton,
  quietButton,
} from "../control_kit.tsx";
import type { ControlProps, PanelProps } from "./control_props.ts";

const MAX_GROUP_DIMENSIONS = 3;

export const groupSummary = ({ payload, host }: ControlProps) => {
  const dimensions = host.dimensions ?? payload.controls?.dimensions;
  return (
    cardGrouping(payload)
      .axes.map((key) => columnTitle(key, dimensions, payload.columns))
      .join(" × ") || undefined
  );
};

export function GroupPanel({ payload, host, edit, close }: PanelProps) {
  const dimensions = host.dimensions ?? payload.controls?.dimensions ?? [];
  const { required, fixed, extra: current } = cardGrouping(payload);
  const [draft, setDraft] = useState<string[] | null>(null);
  const options = dimensions.filter((d) => d.groupable && !fixed.includes(d.key));
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = options.filter(({ title, key }) =>
    `${title} ${key}`.toLowerCase().includes(query),
  );
  const optionKeys = new Set(options.map((d) => d.key));
  const clearLabel = fixed.length ? "不追加分组" : "整体（不分组）";
  const commit = (group_by: string[]) => {
    close();
    edit({ group_by: [...required, ...group_by] });
  };
  const stacking = draft !== null;
  // Crossed columns always show their order; a single one is marked by its name instead.
  const order = draft ?? (current.length > 1 ? current : []);
  return (
    <>
      <p className="px-2 pb-1.5 text-2xs text-secondary">
        {fixed.length
          ? `保留${fixed.map((key) => columnTitle(key, dimensions, payload.columns)).join("、")}，可追加分组`
          : "点名称切换，点右侧 + 交叉分组"}
      </p>
      {options.length > 8 && (
        <SearchField label="搜索分组字段" value={search} onChange={setSearch} />
      )}
      <button type="button" className={menuItem} onClick={() => commit([])}>
        {clearLabel}
        {current.length === 0 && !stacking && <Check className="size-3.5 text-blue-base" />}
      </button>
      {options.length > 0 && (
        <div className="mt-1 pa-fade-y max-h-56 space-y-0.5 overflow-y-auto border-trans-10 border-t pt-1">
          {!matches.length && <ListNote>没有匹配的字段</ListNote>}
          {matches.map((option) => {
            const position = order.indexOf(option.key);
            const sole = !stacking && current.length === 1 && current[0] === option.key;
            return (
              <div key={option.key} className="flex items-center gap-1 pr-1">
                <button type="button" className={menuItem} onClick={() => commit([option.key])}>
                  <span className="truncate">{option.title}</span>
                  {sole && <Check className="size-3.5 shrink-0 text-blue-base" />}
                </button>
                <button
                  type="button"
                  aria-pressed={position >= 0}
                  aria-label={`叠加维度 ${option.title}`}
                  onClick={() =>
                    setDraft((prev) => {
                      const base = prev ?? current.filter((key) => optionKeys.has(key));
                      if (base.includes(option.key)) return base.filter((k) => k !== option.key);
                      return base.length >= MAX_GROUP_DIMENSIONS ? base : [...base, option.key];
                    })
                  }
                  className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm border border-trans-15 text-2xs text-secondary hover:text-primary aria-pressed:border-interactive-base aria-pressed:bg-interactive-base aria-pressed:text-on-interactive pa-focus"
                >
                  {position >= 0 ? position + 1 : <Plus className="size-3" />}
                </button>
              </div>
            );
          })}
        </div>
      )}
      {draft && (
        <PopupFooter note={draft.length ? `已选 ${draft.length} 个维度` : clearLabel}>
          <button type="button" className={quietButton} onClick={() => setDraft(null)}>
            取消
          </button>
          <button type="button" className={primaryButton} onClick={() => commit(draft)}>
            应用
          </button>
        </PopupFooter>
      )}
    </>
  );
}
