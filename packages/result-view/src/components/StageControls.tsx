import {
  type ChartForm,
  DEFAULT_TREND_SERIES,
  MAX_TREND_SERIES,
  type PresentationMode,
} from "@pa/kernel/protocol";
import { ChevronDown, Copy, Diff, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import type {
  ReadingSession,
  StageAction,
  StagePresentation,
} from "../compiler/stage_presentation.ts";
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { CardPopup } from "./CardPopup.tsx";
import {
  CheckRow,
  chipButton,
  iconTrigger,
  ListNote,
  quietButton,
  SearchField,
} from "./control_kit.tsx";
import { IconButton } from "./IconButton.tsx";
import { CHART_FORM_ICON, CHART_FORM_LABEL } from "./PlotEditor.tsx";
import { viewOption, type ViewVisual } from "./ViewSwitch.tsx";

export interface Stage {
  presentation: StagePresentation;
  state: ReadingSession;
  dispatch: (action: StageAction) => void;
  switchMode: (mode: PresentationMode) => void;
}

export interface ResultActions {
  copyTable?: () => void;
  exportCsv?: () => void;
  display?: Stage;
  explain?: () => void;
}

export function viewVisual(presentation: StagePresentation): ViewVisual {
  const form = presentation.activeForm ?? presentation.previewForm;
  if (form) return { form };
  return presentation.capabilities.kinds.includes("matrix") ? { form: "matrix" } : {};
}

function formMenuEntries(
  forms: readonly ChartForm[],
  activeForm: ChartForm | undefined,
  dispatch: (action: StageAction) => void,
): MenuEntry[] {
  return forms.map((form) => {
    const Icon = CHART_FORM_ICON[form];
    return {
      key: `form:${form}`,
      label: CHART_FORM_LABEL[form],
      icon: <Icon />,
      checked: activeForm === form,
      onSelect: () => dispatch({ type: "set_form", form }),
    };
  });
}

function modeEntry(
  option: PresentationMode,
  mode: PresentationMode,
  visual: ViewVisual,
  switchMode: (mode: PresentationMode) => void,
): MenuEntry {
  const { label, icon: Icon } = viewOption(option, visual);
  return {
    key: `mode:${option}`,
    label,
    icon: <Icon />,
    checked: option === mode,
    onSelect: () => switchMode(option),
  };
}

export function SeriesPicker({
  allSeries,
  selectedSeries,
  onChange,
}: {
  allSeries: readonly { key: string; label: string }[];
  selectedSeries: readonly string[];
  onChange: (next: string[] | undefined) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const needle = keyword.trim().toLowerCase();
  const visible = needle
    ? allSeries.filter((item) => item.label.toLowerCase().includes(needle))
    : allSeries;
  return (
    <CardPopup
      className={`${chipButton} -mx-1.5 -my-1`}
      label="选择趋势对比项"
      trigger={
        <>
          <SlidersHorizontal />
          对比项 {selectedSeries.length}/{allSeries.length}
        </>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-book text-2xs text-primary">最多同时对比 {MAX_TREND_SERIES} 项</span>
        <button type="button" onClick={() => onChange(undefined)} className={quietButton}>
          重置前 {DEFAULT_TREND_SERIES} 项
        </button>
      </div>
      <SearchField
        label="搜索对比项"
        placeholder="搜索名称…"
        value={keyword}
        onChange={setKeyword}
        className="mb-2"
      />
      <div className="pa-fade-y max-h-56 space-y-0.5 overflow-y-auto">
        {visible.map((item) => {
          const checked = selectedSeries.includes(item.key);
          return (
            <CheckRow
              key={item.key}
              checked={checked}
              disabled={
                checked ? selectedSeries.length <= 1 : selectedSeries.length >= MAX_TREND_SERIES
              }
              onToggle={() =>
                onChange(
                  checked
                    ? selectedSeries.filter((s) => s !== item.key)
                    : [...selectedSeries, item.key],
                )
              }
            >
              {item.label}
            </CheckRow>
          );
        })}
        {visible.length === 0 && <ListNote>没有匹配项</ListNote>}
      </div>
    </CardPopup>
  );
}

/** The same presentation menu serves a result, its full screen and its board tile. */
export function StageSwitches({
  actions,
  compact = false,
  triggerRef,
}: {
  actions: ResultActions;
  compact?: boolean;
  triggerRef?: React.Ref<HTMLButtonElement>;
}) {
  const onCopy = compact ? actions.copyTable : undefined;
  const copyButton = onCopy && (
    <IconButton label="复制表格" onClick={onCopy}>
      <Copy />
    </IconButton>
  );
  if (!actions.display) return copyButton ?? null;
  const { presentation, dispatch, switchMode } = actions.display;
  const { modes, mode, activeForm, availableForms, deltaToggle } = presentation;
  const visual = viewVisual(presentation);
  const options = modes.flatMap((option) =>
    option === "chart" && availableForms.length
      ? formMenuEntries(availableForms, mode === "chart" ? activeForm : undefined, dispatch)
      : [modeEntry(option, mode, visual, switchMode)],
  );
  const entries: MenuEntry[] = options.length > 1 ? options : [];
  if (deltaToggle)
    entries.push({
      key: "delta",
      label: deltaToggle.label,
      icon: <Diff />,
      onSelect: () => dispatch({ type: "toggle_delta" }),
    });
  if (!entries.length) return copyButton ?? null;
  if (onCopy) entries.push({ key: "copy", label: "复制表格", icon: <Copy />, onSelect: onCopy });
  const current = options.find((entry) => entry.checked);
  const { icon: Current, label } = viewOption(mode, visual);
  const title = current?.label ?? label;

  return (
    <CardMenu
      triggerRef={triggerRef}
      label="显示方式"
      title={`显示方式 · ${title}`}
      align="end"
      className={
        compact
          ? iconTrigger
          : "inline-flex min-h-7 pointer-coarse:min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-secondary text-xs hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus [&_svg]:size-4"
      }
      trigger={
        <>
          <span
            data-mode={mode}
            data-form={visual.form}
            className={compact ? "" : "inline-flex @max-xs:hidden"}
          >
            <Current />
          </span>
          {!compact && (
            <>
              {title}
              <ChevronDown className="size-3!" />
            </>
          )}
        </>
      }
      entries={entries}
    />
  );
}
