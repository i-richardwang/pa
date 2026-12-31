import {
  type ChartForm,
  DEFAULT_TREND_SERIES,
  MAX_TREND_SERIES,
  type PresentationMode,
} from "@pa/kernel/protocol";
import { BarChart3, ChevronDown, Copy, Diff, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useState } from "react";
import type {
  ReadingSession,
  StageAction,
  StagePresentation,
} from "../compiler/stage_presentation.ts";
import type { AnalysisPage } from "./CardToolbar.tsx";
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

type ResultAction = { label: string; onSelect: () => void };

export interface ResultActions {
  copyTable?: ResultAction;
  exportCsv?: ResultAction;
  display?: Stage;
}

function viewVisual(presentation: StagePresentation): ViewVisual {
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
      <div data-searchable className="space-y-0.5">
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

/** The workspace separates mode changes from options specific to the visible result. */
export function WorkspaceModes({
  display,
  Segmented,
}: {
  display?: Stage;
  Segmented: AnalysisPage["Segmented"];
}) {
  if (!display || display.presentation.modes.length < 2) return null;
  const { presentation, switchMode } = display;
  const visual = viewVisual(presentation);
  return (
    <Segmented
      aria-label="结果视图"
      value={presentation.mode}
      options={presentation.modes.map((value) => {
        const { icon: Icon, label } = viewOption(value, visual);
        return { value, label, icon: <Icon /> };
      })}
      onValueChange={switchMode}
    />
  );
}

export function presentationEntries(
  display: Stage,
  plot?: { panel: ReactNode; disabled: boolean },
): MenuEntry[] {
  const { presentation, dispatch, switchMode } = display;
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
  if (plot) entries.push({ key: "plot", label: "选择指标绘图", icon: <BarChart3 />, ...plot });
  return entries;
}

/** The same presentation menu serves a result, its full screen and its board tile. */
export function StageSwitches({
  actions,
  placement = "inline",
  triggerRef,
  plot,
}: {
  plot?: { panel: ReactNode; disabled: boolean };
  actions: ResultActions;
  placement?: "inline" | "reading" | "page";
  triggerRef?: React.Ref<HTMLButtonElement>;
}) {
  const copy = placement === "reading" ? actions.copyTable : undefined;
  const copyButton = copy && (
    <IconButton label={copy.label} onClick={copy.onSelect}>
      <Copy />
    </IconButton>
  );
  if (!actions.display) return copyButton ?? null;
  const { presentation, dispatch } = actions.display;
  const { mode, activeForm, availableForms, deltaToggle } = presentation;
  const visual = viewVisual(presentation);
  if (placement === "page") {
    const forms = mode === "chart" ? formMenuEntries(availableForms, activeForm, dispatch) : [];
    const current = forms.find((entry) => entry.checked);
    return (
      <>
        {plot && (
          <CardPopup
            className={chipButton}
            label="选择指标绘图"
            trigger={
              <>
                <BarChart3 />
                选列绘图
              </>
            }
            disabled={plot.disabled}
          >
            {plot.panel}
          </CardPopup>
        )}
        {forms.length > 1 && (
          <CardMenu
            triggerRef={triggerRef}
            className={chipButton}
            label="图表类型"
            trigger={
              <>
                {current?.icon}
                {current?.label ?? "图表类型"}
                <ChevronDown />
              </>
            }
            entries={forms}
          />
        )}
        {deltaToggle && (
          <button
            type="button"
            className={chipButton}
            onClick={() => dispatch({ type: "toggle_delta" })}
          >
            <Diff />
            {deltaToggle.label}
          </button>
        )}
      </>
    );
  }
  const entries = presentationEntries(actions.display, plot);
  if (!entries.length) return copyButton ?? null;
  if (copy) entries.push({ key: "copy", icon: <Copy />, ...copy });
  const { icon: Current, label } = viewOption(mode, visual);
  const title = mode === "chart" && activeForm ? CHART_FORM_LABEL[activeForm] : label;

  return (
    <CardMenu
      triggerRef={triggerRef}
      label="显示方式"
      title={`显示方式 · ${title}`}
      align="end"
      className={iconTrigger}
      toolbar={placement === "inline" ? "显示" : undefined}
      trigger={
        <>
          <Current data-mode={mode} data-form={visual.form} />
          <span className="sr-only">{title}</span>
        </>
      }
      entries={entries}
    />
  );
}
