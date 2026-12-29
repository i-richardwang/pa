import { Check, Layers } from "lucide-react";
import { useRef, useState } from "react";
import { cardGrouping } from "@pa/kernel/protocol";
import { columnTitle } from "../../view_edit.ts";
import {
  pickerOptions,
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

export function GroupPanel({ payload, host, edit, close, navigation }: PanelProps) {
  const dimensions = host.dimensions ?? payload.controls?.dimensions ?? [];
  const { required, fixed, extra: current } = cardGrouping(payload);
  const options = dimensions.filter((d) => d.groupable && !fixed.includes(d.key));
  return (
    <>
      {navigation}
      <GroupPicker
        options={options}
        current={current}
        fixed={fixed.map((key) => columnTitle(key, dimensions, payload.columns))}
        commit={(group_by) => {
          close();
          edit({ group_by: [...required, ...group_by] });
        }}
      />
    </>
  );
}

export function GroupPicker({
  options,
  current,
  fixed = [],
  commit,
}: {
  options: readonly { key: string; title: string }[];
  current: readonly string[];
  fixed?: readonly string[];
  commit: (keys: string[]) => void;
}) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = options.filter(({ title, key }) =>
    `${title} ${key}`.toLowerCase().includes(query),
  );
  const optionKeys = new Set(options.map((d) => d.key));
  const clearLabel = fixed.length ? "不追加分组" : "整体（不分组）";
  const modeButton = useRef<HTMLButtonElement>(null);
  const selected = draft ?? current;
  const numbered = draft !== null || current.length > 1;
  return (
    <>
      {fixed.length > 0 && (
        <p className="px-2 pb-1.5 text-2xs text-secondary">保留{fixed.join("、")}</p>
      )}
      {options.length > 8 && (
        <SearchField label="搜索分组字段" value={search} onChange={setSearch} />
      )}
      <div className="pa-group-mode flex items-center gap-1">
        <button
          type="button"
          className={menuItem}
          onClick={() => {
            if (!draft) return commit([]);
            modeButton.current?.focus({ preventScroll: true });
            setDraft([]);
          }}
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
      <div className="pa-group-results" data-searchable={options.length > 8 || undefined}>
        {options.length > 0 && (
          <div
            className={`${pickerOptions} pa-group-options mt-1 max-h-56 border-trans-10 border-t pt-1`}
          >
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
      </div>
    </>
  );
}
