import { Check, Layers } from "lucide-react";
import { useRef, useState } from "react";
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
  const modeButton = useRef<HTMLButtonElement>(null);
  const selected = draft ?? current;
  const numbered = draft !== null || current.length > 1;
  return (
    <>
      {fixed.length > 0 && (
        <p className="px-2 pb-1.5 text-2xs text-secondary">
          保留{fixed.map((key) => columnTitle(key, dimensions, payload.columns)).join("、")}
        </p>
      )}
      {options.length > 8 && (
        <SearchField label="搜索分组字段" value={search} onChange={setSearch} />
      )}
      <div className="flex items-center gap-1">
        <button
          type="button"
          className={menuItem}
          onClick={() => (draft ? setDraft([]) : commit([]))}
          disabled={draft?.length === 0}
        >
          {draft ? "清空选择" : clearLabel}
          {!draft && !current.length && <Check className="size-3.5 text-blue-base" />}
        </button>
        {options.length > 1 && (
          <button
            ref={modeButton}
            type="button"
            className={`${quietButton} flex shrink-0 items-center gap-1 aria-pressed:bg-trans-5 aria-pressed:text-primary`}
            aria-pressed={draft !== null}
            onClick={() => setDraft(draft ? null : current.filter((key) => optionKeys.has(key)))}
          >
            <Layers className="size-3.5" />
            交叉分组
          </button>
        )}
      </div>
      {options.length > 0 && (
        <div className="mt-1 pa-fade-y max-h-56 space-y-0.5 overflow-y-auto border-trans-10 border-t pt-1">
          {!matches.length && <ListNote>没有匹配的字段</ListNote>}
          {matches.map(({ key, title }) => {
            const position = selected.indexOf(key);
            const active = position >= 0;
            return (
              <button
                key={key}
                type="button"
                className={menuItem}
                aria-pressed={active}
                aria-description={active && numbered ? `第 ${position + 1} 个维度` : undefined}
                disabled={!!draft && !active && draft.length >= MAX_GROUP_DIMENSIONS}
                onClick={() => {
                  if (!draft) return commit([key]);
                  setDraft(active ? draft.filter((item) => item !== key) : [...draft, key]);
                }}
              >
                <span className="truncate">{title}</span>
                {active &&
                  (numbered ? (
                    <span
                      aria-hidden="true"
                      className="grid size-4 shrink-0 place-items-center rounded-sm bg-trans-5 text-2xs text-primary tabular-nums"
                    >
                      {position + 1}
                    </span>
                  ) : (
                    <Check className="size-3.5 shrink-0 text-blue-base" />
                  ))}
              </button>
            );
          })}
        </div>
      )}
      {draft && (
        <PopupFooter note={`已选 ${draft.length} / ${MAX_GROUP_DIMENSIONS}`}>
          <button
            type="button"
            className={quietButton}
            onClick={() => {
              setDraft(null);
              modeButton.current?.focus();
            }}
          >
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
